/**
 * Google review reply queue: which public reviews to answer first, with a draft for each.
 *
 * The owner pastes a CSV, or uploads the reviews JSON from a Google Business Profile export. Everything runs
 * in the browser: nothing is sent to Google or to our server, and nothing is posted. The owner copies each
 * draft and posts it in Google by hand.
 *
 * The queue rules (privacy and safety complaints first, then unanswered reviews lowest rating and oldest first,
 * a 48-hour flag, themes only when 3+ reviews share them, age counted from the first posted date) follow the
 * review-reply skill in github.com/Ryze-AI-Adgent/google-business-profile-mcp (MIT, Copyright (c) 2026 Ryze AI).
 * The code is written for ReputationFlow; no code from that repository is copied.
 */
import { REPLY_TOPIC_LABELS, reviewReplyDrafts, type ReplyStars, type ReplyTopic } from "@/lib/review-reply"

export interface QueueReview {
  id: string
  author: string
  rating: number | null
  text: string
  postedAt: string | null
  replied: boolean | null
  location: string
}

export interface QueueItem extends QueueReview {
  ageDays: number | null
  overdue: boolean
  topic: ReplyTopic
  urgent: boolean
  drafts: [string, string]
}

export interface ReplyQueue {
  urgent: QueueItem[]
  queue: QueueItem[]
  check: Array<QueueReview & { reason: string }>
  themes: Array<{ topic: ReplyTopic; label: string; count: number; withText: number; ids: string[] }>
  duplicates: number
  replied: number
  total: number
}

export const DEFAULT_TARGET_HOURS = 48
const DAY = 86_400_000

/* ---------- Parsing ---------- */

/** RFC 4180 CSV, including quoted commas and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  const src = text.replace(/^\uFEFF/, "")
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"'
        i += 1
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ",") {
      row.push(field)
      field = ""
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else field += ch
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((cell) => cell.trim()))
}

const STAR_WORDS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 }

export function parseRating(value: unknown): number | null {
  const raw = String(value ?? "").trim().toUpperCase()
  if (STAR_WORDS[raw]) return STAR_WORDS[raw]
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.round(n) : null
}

function parseDate(value: unknown): string | null {
  const raw = String(value ?? "").trim()
  if (!raw) return null
  const t = Date.parse(raw)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

function parseReplied(value: unknown): boolean | null {
  const raw = String(value ?? "").trim().toLowerCase()
  if (!raw) return null
  if (["no", "n", "false", "0", "unreplied", "unanswered", "none", "not replied"].includes(raw)) return false
  if (["yes", "y", "true", "1", "replied", "answered", "responded"].includes(raw)) return true
  return null // anything else (pending, draft, a typo) is unknown, so it goes to "check in Google"
}

/** Placeholder text in an owner-reply column ("-", "N/A", "No") is not a real reply. */
const PLACEHOLDER_REPLY = /^(-+|n\/?a|na|none|no|nil|null|tbd|pending|\.)$/i

function replyFromText(replyText: string): boolean {
  return !PLACEHOLDER_REPLY.test(replyText.trim())
}

const HEADER_ALIASES: Record<keyof Omit<QueueReview, "replied"> | "replied" | "reply", string[]> = {
  id: ["id", "review id", "reviewid", "review_id", "link", "review link", "url"],
  author: ["author", "name", "reviewer", "reviewer name", "customer", "display name"],
  rating: ["rating", "stars", "star rating", "starrating", "score"],
  text: ["text", "review", "comment", "review text", "content", "body"],
  postedAt: ["date", "posted", "created", "create time", "createtime", "date posted", "review date", "time"],
  replied: ["replied", "reply status", "status", "answered", "has reply"],
  reply: ["reply", "owner reply", "response", "reply text", "owner response"],
  location: ["location", "store", "branch", "business", "location name"],
}

function headerIndex(headers: string[], key: keyof typeof HEADER_ALIASES) {
  const wanted = HEADER_ALIASES[key]
  return headers.findIndex((h) => wanted.includes(h.trim().toLowerCase()))
}

/** Reads a CSV with a header row. Column names are matched loosely (Rating/Stars, Text/Review/Comment, …). */
export function reviewsFromCsv(text: string): QueueReview[] {
  const rows = parseCsv(text)
  if (rows.length < 2) return []
  const headers = rows[0]
  const col = Object.fromEntries(
    (Object.keys(HEADER_ALIASES) as Array<keyof typeof HEADER_ALIASES>).map((key) => [key, headerIndex(headers, key)]),
  ) as Record<keyof typeof HEADER_ALIASES, number>
  const at = (row: string[], i: number) => (i >= 0 ? (row[i] ?? "").trim() : "")
  return rows.slice(1).map((row, index) => {
    const replyText = at(row, col.reply)
    const status = at(row, col.replied)
    return {
      id: at(row, col.id) || `row-${index + 2}`,
      author: at(row, col.author),
      rating: parseRating(at(row, col.rating)),
      text: at(row, col.text),
      postedAt: parseDate(at(row, col.postedAt)),
      replied: status ? parseReplied(status) : replyText ? replyFromText(replyText) : col.reply >= 0 ? false : null,
      location: at(row, col.location),
    }
  })
}

type GbpReview = {
  reviewId?: string
  name?: string
  reviewer?: { displayName?: string }
  starRating?: string | number
  comment?: string
  createTime?: string
  reviewReply?: { comment?: string } | null
}

/** Reads the Google Business Profile reviews JSON ({ reviews: [...] } or a bare array), as in a profile data export. */
export function reviewsFromGbpJson(text: string): QueueReview[] {
  const data = JSON.parse(text) as { reviews?: GbpReview[] } | GbpReview[]
  const list = Array.isArray(data) ? data : Array.isArray(data.reviews) ? data.reviews : []
  return list.map((r, index) => ({
    id: String(r.reviewId || r.name || `review-${index + 1}`),
    author: r.reviewer?.displayName ?? "",
    rating: parseRating(r.starRating),
    text: originalComment(r.comment ?? ""),
    postedAt: parseDate(r.createTime),
    replied: Boolean(r.reviewReply?.comment),
    location: "",
  }))
}

/**
 * Google adds machine translations to a review's comment in two layouts:
 *   "<original> (Translated by Google) <translation>"
 *   "(Translated by Google) <translation> (Original) <original>"
 * Keep the reviewer's own words in either case.
 */
export function originalComment(comment: string): string {
  const original = comment.match(/\(Original\)([\s\S]*)$/)
  if (original && original[1].trim()) return original[1].trim()
  const before = comment.replace(/\(Translated by Google\)[\s\S]*$/, "").trim()
  return before || comment.replace(/\(Translated by Google\)/g, "").trim()
}

/**
 * A Google Takeout export splits reviews across reviews.json, reviews-1.json, reviews-2.json and so on.
 * Merges several uploaded JSON files into one list so none are left out. CSVs are joined by header.
 */
export function mergeReviewFiles(texts: string[]): string {
  const files = texts.map((t) => t.replace(/^\uFEFF/, "").trim()).filter(Boolean)
  if (files.length <= 1) return files[0] ?? ""
  const isJson = (t: string) => t.startsWith("{") || t.startsWith("[")
  if (files.every(isJson)) {
    const reviews: GbpReview[] = []
    for (const file of files) {
      const data = JSON.parse(file) as { reviews?: GbpReview[] } | GbpReview[]
      reviews.push(...(Array.isArray(data) ? data : Array.isArray(data.reviews) ? data.reviews : []))
    }
    return JSON.stringify({ reviews }, null, 1)
  }
  if (files.some(isJson)) throw new Error("Upload either JSON files or CSV files, not both at once.")
  const [first, ...rest] = files
  const header = first.split(/\r?\n/, 1)[0]
  return [first, ...rest.map((csv) => (csv.split(/\r?\n/, 1)[0] === header ? csv.slice(header.length).replace(/^\r?\n/, "") : csv))].join("\n")
}

export function parseReviews(text: string): QueueReview[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return reviewsFromGbpJson(trimmed)
  return reviewsFromCsv(trimmed)
}

/* ---------- Classifying ---------- */

// Order breaks ties: the more specific complaint wins over a passing mention of a person.
const TOPIC_WORDS: Record<Exclude<ReplyTopic, "none">, RegExp> = {
  quality: /\b(quality|broke|broken|leak(s|ing|ed)?|redo|sloppy|fixed it|workmanship|didn'?t work|stopped working|great work|excellent work)\b/i,
  wait: /\b(wait(ed|ing)?|late|on time|no[- ]show|hours? late|took forever|delay(ed)?|schedul(e|ing)|appointment)\b/i,
  price: /\b(price|pricing|expensive|overcharg\w*|billed|billing|invoice[ds]?|cost|quote|fee|cheap|fair price|charged)\b|\b(the|my|our|final) bill\b/i,
  communication: /\b(call(ed)? back|never called|no response|didn'?t answer|communicat\w*|text(ed)?|email(ed)?|update(s|d)?|voicemail)\b/i,
  cleanliness: /\b(clean(ed|ing|up)?|mess(y)?|dirty|trash|debris|dust)\b/i,
  staff: /\b(rude|staff|tech(nician)?|employee|manager|attitude|friendly|polite|helpful|nice guy|crew)\b/i,
}

/** Concrete privacy, safety or discrimination complaints: the owner handles these today, whatever their age. */
const URGENT = /\b(threat\w*|assault\w*|injur\w*|hurt me|unsafe|danger(ous)?|police|harass\w*|racis[mt]\w*|discriminat\w*|because i('| a)m (black|gay|disabled|a woman)|shared my (photo|data|info)|recorded me|posted my|my (address|number) online|stole|stolen|steal(ing)?|theft)\b/i

/** The topic with the most matching words; ties go to the earlier topic in TOPIC_WORDS. */
export function topicOf(text: string): ReplyTopic {
  let best: ReplyTopic = "none"
  let bestHits = 0
  for (const [topic, re] of Object.entries(TOPIC_WORDS) as Array<[ReplyTopic, RegExp]>) {
    const hits = text.match(new RegExp(re.source, "gi"))?.length ?? 0
    if (hits > bestHits) {
      best = topic
      bestHits = hits
    }
  }
  return best
}

export function isUrgent(text: string): boolean {
  return URGENT.test(text)
}

function starsFor(rating: number): ReplyStars {
  return (Math.min(5, Math.max(1, Math.round(rating))) as ReplyStars)
}

/* ---------- Queue ---------- */

export function buildQueue(
  input: QueueReview[],
  options: { now?: Date; targetHours?: number; businessName?: string; contact?: string; signOff?: string; privacySensitive?: boolean } = {},
): ReplyQueue {
  const now = (options.now ?? new Date()).getTime()
  const target = options.targetHours && options.targetHours > 0 ? options.targetHours : DEFAULT_TARGET_HOURS

  const seen = new Set<string>()
  const reviews: QueueReview[] = []
  let duplicates = 0
  for (const r of input) {
    const key = r.id && !/^(row|review)-\d+$/.test(r.id)
      ? `${r.location}|${r.id}`
      : `${r.location}|${r.author}|${r.rating}|${r.postedAt}|${r.text}`
    if (seen.has(key)) {
      duplicates += 1
      continue
    }
    seen.add(key)
    reviews.push(r)
  }

  const check: ReplyQueue["check"] = []
  const open: QueueItem[] = []
  let replied = 0
  for (const r of reviews) {
    if (r.replied === true) {
      replied += 1
      continue
    }
    if (r.replied === null) {
      check.push({ ...r, reason: "Reply status unknown: check in Google before answering" })
      continue
    }
    if (r.rating === null) {
      check.push({ ...r, reason: "Star rating missing" })
      continue
    }
    const ageDays = r.postedAt ? Math.max(0, Math.floor((now - Date.parse(r.postedAt)) / DAY)) : null
    if (ageDays === null) check.push({ ...r, reason: "Date missing, so its age is unknown (still in the queue)" })
    const topic = topicOf(r.text)
    const urgent = isUrgent(r.text)
    const drafts = urgent
      ? urgentDrafts(r.author, options.businessName, options.contact, options.signOff)
      : reviewReplyDrafts({
          stars: starsFor(r.rating),
          topic,
          reviewerName: r.author,
          businessName: options.businessName,
          contact: options.contact,
          signOff: options.signOff,
          privacySensitive: options.privacySensitive,
        })
    open.push({
      ...r,
      ageDays,
      overdue: r.postedAt ? now - Date.parse(r.postedAt) > target * 3_600_000 : false,
      topic,
      urgent,
      drafts: r.text ? drafts : ratingOnlyDrafts(r.author, r.rating, options.businessName, options.signOff, options.privacySensitive),
    })
  }

  const order = (a: QueueItem, b: QueueItem) =>
    (a.rating ?? 0) - (b.rating ?? 0) || (b.ageDays ?? -1) - (a.ageDays ?? -1)
  const urgent = open.filter((item) => item.urgent).sort(order)
  const queue = open.filter((item) => !item.urgent).sort(order)

  // Recurring complaints across every critical review with text (3 stars or fewer), replied or not.
  // Praise is left out so "friendly staff" in five-star reviews never shows up as a staff problem.
  const withText = reviews.filter((r) => r.text && r.rating !== null && r.rating <= 3)
  const byTopic = new Map<ReplyTopic, string[]>()
  for (const r of withText) {
    const t = topicOf(r.text)
    if (t === "none") continue
    byTopic.set(t, [...(byTopic.get(t) ?? []), r.id])
  }
  const themes = [...byTopic.entries()]
    .filter(([, ids]) => ids.length >= 3)
    .map(([topic, ids]) => ({ topic, label: REPLY_TOPIC_LABELS[topic], count: ids.length, withText: withText.length, ids }))
    .sort((a, b) => b.count - a.count)

  return { urgent, queue, check, themes, duplicates, replied, total: reviews.length }
}

function firstName(author: string) {
  return author.replace(/\s+/g, " ").trim().split(" ")[0]?.slice(0, 40) ?? ""
}

function urgentDrafts(author: string, business = "", contact = "", signOff = ""): [string, string] {
  const hi = firstName(author) ? `Hi ${firstName(author)},` : "Hi,"
  const reach = contact.trim() ? `Please contact me directly at ${contact.trim()}.` : `Please contact ${business.trim() || "us"} and ask for the owner.`
  const end = signOff.trim() ? `\n\n${signOff.trim()}` : ""
  return [
    `${hi} thank you for telling us. We take this seriously and want to hear from you directly. ${reach}${end}`,
    `${hi} we take this seriously. ${reach}${end}`,
  ]
}

function ratingOnlyDrafts(author: string, rating: number | null, business = "", signOff = "", privacy = false): [string, string] {
  const hi = firstName(author) ? `Hi ${firstName(author)},` : "Hi,"
  const name = business.trim() || "us"
  const end = signOff.trim() ? `\n\n${signOff.trim()}` : ""
  // Privacy mode: never confirm that the reviewer was a customer, patient or client.
  if (privacy) {
    return [
      `${hi} thank you for taking the time to leave a rating for ${name}.${end}`,
      `${hi} thank you for your rating. We welcome feedback any time.${end}`,
    ]
  }
  if ((rating ?? 0) >= 4) return [`${hi} thank you for the stars and for choosing ${name}.${end}`, `${hi} thank you for rating ${name}.${end}`]
  return [
    `${hi} thank you for the rating. If you are willing, we would like to hear what we could have done better.${end}`,
    `${hi} thank you for the rating. We would like to hear more about your visit.${end}`,
  ]
}

/** CSV the owner can fill in by hand, matching the headers reviewsFromCsv understands. */
export const SAMPLE_CSV = `Review ID,Name,Rating,Date,Review,Owner reply,Location
r-101,Pat Lee,1,2026-12-18,"Tech showed up two hours late and never called.",,Main St
r-102,Sam Ortiz,5,2026-12-20,"Fast, friendly crew and a fair price.",,Main St
r-103,Jo Kim,4,2026-12-01,"Good work. A little pricey.",Thanks Jo!,Main St`
