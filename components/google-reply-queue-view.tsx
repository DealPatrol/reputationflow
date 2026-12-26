"use client"

import { useMemo, useState } from "react"
import { AlertTriangle, Check, Clipboard, ExternalLink, Lock, Upload } from "lucide-react"
import { buildQueue, DEFAULT_TARGET_HOURS, mergeReviewFiles, parseReviews, SAMPLE_CSV, type QueueItem } from "@/lib/google-reply-queue"

interface GoogleReplyQueueViewProps {
  isPremium: boolean
  businessName: string
  onUpgrade?: () => void
}

const GBP_REVIEWS_URL = "https://business.google.com/reviews"

function Stars({ value }: { value: number | null }) {
  return <span className="font-semibold text-amber-600">{value === null ? "?" : "★".repeat(value) + "☆".repeat(5 - value)}</span>
}

function ItemCard({ item }: { item: QueueItem }) {
  const [copied, setCopied] = useState<number | null>(null)
  const copy = async (index: number) => {
    try {
      await navigator.clipboard.writeText(item.drafts[index])
      setCopied(index)
      window.setTimeout(() => setCopied(null), 1500)
    } catch {
      setCopied(null)
    }
  }
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Stars value={item.rating} />
        <span className="font-semibold text-slate-900">{item.author || "Google user"}</span>
        <span className="text-slate-500">
          {item.ageDays === null ? "age unknown" : `${item.ageDays} ${item.ageDays === 1 ? "day" : "days"} old`}
          {item.location ? ` · ${item.location}` : ""}
        </span>
        {item.overdue && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">Waiting too long</span>}
      </div>
      {item.text && <p className="mt-2 text-sm text-slate-700">“{item.text.length > 280 ? `${item.text.slice(0, 280)}…` : item.text}”</p>}
      <div className="mt-3 space-y-2">
        {item.drafts.map((draft, index) => (
          <div key={index} className="rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
            <p className="whitespace-pre-line">{draft}</p>
            <button
              type="button"
              onClick={() => copy(index)}
              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[#4E5E52] hover:text-slate-900"
            >
              {copied === index ? <Check size={14} /> : <Clipboard size={14} />}
              {copied === index ? "Copied" : index === 0 ? "Copy draft" : "Copy short draft"}
            </button>
          </div>
        ))}
      </div>
    </li>
  )
}

/** Paste or upload Google reviews; see which to answer first, with drafts to copy into Google. Professional plan. */
export function GoogleReplyQueueView({ isPremium, businessName, onUpgrade }: GoogleReplyQueueViewProps) {
  const [raw, setRaw] = useState("")
  const [contact, setContact] = useState("")
  const [signOff, setSignOff] = useState("")
  const [targetHours, setTargetHours] = useState(String(DEFAULT_TARGET_HOURS))
  const [privacySensitive, setPrivacySensitive] = useState(false)
  const [error, setError] = useState("")

  const result = useMemo(() => {
    if (!raw.trim()) return null
    try {
      const reviews = parseReviews(raw)
      if (!reviews.length) return { error: "No reviews found. The first line should be column names such as Name, Rating, Date, Review, Owner reply." }
      return {
        queue: buildQueue(reviews, {
          businessName,
          contact,
          signOff,
          privacySensitive,
          targetHours: Number(targetHours) || DEFAULT_TARGET_HOURS,
        }),
      }
    } catch {
      return { error: "That file could not be read. Paste a CSV with a header row, or the reviews JSON from your Google profile export." }
    }
  }, [raw, businessName, contact, signOff, privacySensitive, targetHours])

  const loadFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (!files.length) return
    if (files.reduce((sum, file) => sum + file.size, 0) > 20_000_000) {
      setError("Those files are over 20 MB together. Upload fewer at a time.")
      return
    }
    setError("")
    try {
      // Google Takeout splits reviews into reviews.json, reviews-1.json, …: pick them all at once.
      setRaw(mergeReviewFiles(await Promise.all(files.map((file) => file.text()))))
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith("Upload") ? err.message : "Those files could not be read.")
    }
  }

  if (!isPremium) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Lock size={16} /> Google review reply queue is on Professional
        </p>
        <p className="mt-2 text-sm text-slate-600">
          Paste or upload your Google reviews and see which ones to answer first: privacy and safety complaints, then
          unanswered low ratings and the oldest. Each one comes with two reply drafts you copy into Google, plus the
          complaints that keep coming up.
        </p>
        {onUpgrade && (
          <button
            type="button"
            onClick={onUpgrade}
            className="mt-4 rounded-lg bg-[#E84630] px-4 py-2 text-sm font-bold text-white hover:bg-[#D13823]"
          >
            Upgrade to Professional, $20/mo
          </button>
        )}
      </section>
    )
  }

  const queue = result && "queue" in result ? result.queue : null

  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Google review reply queue</h2>
        <p className="text-sm text-slate-500">
          Paste a CSV of your reviews (Name, Rating, Date, Review, Owner reply), or upload the reviews files from your Google
          profile export (pick every reviews file at once). It stays in your browser. Nothing is posted: copy each draft, read it, and reply in Google.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="space-y-2">
          <textarea
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            rows={8}
            placeholder={SAMPLE_CSV}
            className="w-full rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs text-slate-800"
            aria-label="Reviews CSV or JSON"
          />
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[#4E5E52]">
              <Upload size={15} /> Upload .csv or .json
              <input type="file" multiple accept=".csv,.json,text/csv,application/json" className="hidden" onChange={(e) => void loadFiles(e.target.files)} />
            </label>
            <button type="button" className="font-semibold text-slate-600 underline" onClick={() => setRaw(SAMPLE_CSV)}>
              Try the sample
            </button>
            <a className="inline-flex items-center gap-1 text-slate-600 underline" href={GBP_REVIEWS_URL} target="_blank" rel="noreferrer">
              Your reviews in Google <ExternalLink size={13} />
            </a>
          </div>
        </div>
        <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <label className="block">
            <span className="text-slate-600">Phone or email for unhappy customers</span>
            <input value={contact} onChange={(e) => setContact(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1" />
          </label>
          <label className="block">
            <span className="text-slate-600">Sign-off (e.g. Dana, owner)</span>
            <input value={signOff} onChange={(e) => setSignOff(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1" />
          </label>
          <label className="block">
            <span className="text-slate-600">Your reply target, in hours</span>
            <input value={targetHours} inputMode="numeric" onChange={(e) => setTargetHours(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1" />
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={privacySensitive} onChange={(e) => setPrivacySensitive(e.target.checked)} className="mt-1" />
            <span className="text-slate-600">Health, legal or financial business (never confirm someone was a client)</span>
          </label>
        </div>
      </div>

      {(error || (result && "error" in result)) && <p className="text-sm text-red-700">{error || (result as { error: string }).error}</p>}

      {queue && (
        <div className="space-y-5">
          <p className="text-sm text-slate-600">
            {queue.total} reviews: {queue.urgent.length + queue.queue.length} to answer, {queue.replied} already answered
            {queue.check.length ? `, ${queue.check.length} to check by hand` : ""}
            {queue.duplicates ? `, ${queue.duplicates} duplicates removed` : ""}. The {Number(targetHours) || DEFAULT_TARGET_HOURS}-hour flag
            is your own target, not a Google rule.
          </p>

          {queue.urgent.length > 0 && (
            <div>
              <h3 className="flex items-center gap-2 font-bold text-red-700"><AlertTriangle size={16} /> Handle today</h3>
              <p className="mb-2 text-sm text-slate-500">
                These mention safety, privacy or unfair treatment. Keep the public reply short and talk to the customer directly.
              </p>
              <ul className="space-y-3">{queue.urgent.map((item) => <ItemCard key={`${item.location}-${item.id}`} item={item} />)}</ul>
            </div>
          )}

          {queue.queue.length > 0 && (
            <div>
              <h3 className="font-bold text-slate-900">Answer next</h3>
              <p className="mb-2 text-sm text-slate-500">Lowest rating first, then the oldest.</p>
              <ul className="space-y-3">{queue.queue.map((item) => <ItemCard key={`${item.location}-${item.id}`} item={item} />)}</ul>
            </div>
          )}

          {queue.themes.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-bold text-slate-900">Comes up again and again</h3>
              <ul className="mt-2 space-y-1 text-sm text-slate-700">
                {queue.themes.map((theme) => (
                  <li key={theme.topic}>
                    <b>{theme.label}</b>: {theme.count} of {theme.withText} reviews with text. Fixing this one stops new reviews about it.
                  </li>
                ))}
              </ul>
            </div>
          )}

          {queue.check.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-bold text-slate-900">Check by hand</h3>
              <ul className="mt-2 space-y-1 text-sm text-slate-700">
                {queue.check.map((item) => (
                  <li key={`check-${item.location}-${item.id}`}>
                    {item.author || item.id}: {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
