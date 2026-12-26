import { describe, expect, it } from "vitest"
import { BANNED_REPLY_PHRASES } from "@/lib/review-reply"
import { buildQueue, parseCsv, parseReviews, SAMPLE_CSV, topicOf } from "@/lib/google-reply-queue"

const now = new Date("2026-12-26T12:00:00Z")

describe("Google review reply queue", () => {
  it("parses quoted CSV fields with commas and line breaks", () => {
    expect(parseCsv('a,b\n"1, 2","line\nbreak"\n')).toEqual([["a", "b"], ["1, 2", "line\nbreak"]])
  })

  it("reads the sample CSV and the Google profile JSON", () => {
    const csv = parseReviews(SAMPLE_CSV)
    expect(csv).toHaveLength(3)
    expect(csv[0]).toMatchObject({ id: "r-101", rating: 1, replied: false, location: "Main St" })
    expect(csv[2].replied).toBe(true)
    const json = parseReviews(
      JSON.stringify({
        reviews: [
          { reviewId: "g1", reviewer: { displayName: "Ann" }, starRating: "TWO", comment: "Rude on the phone", createTime: "2026-12-01T00:00:00Z" },
          { reviewId: "g2", starRating: "FIVE", createTime: "2026-12-02T00:00:00Z", reviewReply: { comment: "Thanks!" } },
        ],
      }),
    )
    expect(json[0]).toMatchObject({ id: "g1", author: "Ann", rating: 2, replied: false })
    expect(json[1]).toMatchObject({ rating: 5, replied: true })
  })

  it("puts unanswered reviews lowest rating, then oldest, first and flags the 48-hour mark", () => {
    const q = buildQueue(parseReviews(SAMPLE_CSV), { now, businessName: "Oak Plumbing" })
    expect(q.queue.map((item) => item.id)).toEqual(["r-101", "r-102"])
    expect(q.queue[0]).toMatchObject({ ageDays: 8, overdue: true, topic: "wait" })
    expect(q.replied).toBe(1)
    expect(q.queue[0].drafts[0]).toMatch(/^Hi Pat,/)
  })

  it("handles privacy and safety complaints first and never offers incentives", () => {
    const q = buildQueue(
      [
        { id: "1", author: "Lee", rating: 5, text: "Great", postedAt: "2026-12-25T00:00:00Z", replied: false, location: "" },
        { id: "2", author: "Max", rating: 3, text: "Your tech threatened me in my driveway", postedAt: "2026-12-25T00:00:00Z", replied: false, location: "" },
      ],
      { now },
    )
    expect(q.urgent.map((item) => item.id)).toEqual(["2"])
    for (const item of [...q.urgent, ...q.queue]) {
      for (const draft of item.drafts) for (const phrase of BANNED_REPLY_PHRASES) expect(draft.toLowerCase()).not.toContain(phrase)
    }
  })

  it("dedupes, keeps unknown status out of the queue, and needs 3 reviews for a theme", () => {
    const base = { rating: 2, postedAt: "2026-12-20T00:00:00Z", location: "" }
    const q = buildQueue(
      [
        { ...base, id: "a", author: "A", text: "Way too expensive", replied: false },
        { ...base, id: "a", author: "A", text: "Way too expensive", replied: false },
        { ...base, id: "b", author: "B", text: "They overcharged me", replied: true },
        { ...base, id: "c", author: "C", text: "The bill was double the quote", replied: null },
        { ...base, id: "d", author: "D", text: "Left a mess", replied: false },
      ],
      { now },
    )
    expect(q.duplicates).toBe(1)
    expect(q.check.map((item) => item.id)).toEqual(["c"])
    expect(q.themes).toEqual([{ topic: "price", label: "Price or the bill", count: 3, withText: 4, ids: ["a", "b", "c"] }])
    expect(topicOf("left a mess")).toBe("cleanliness")
  })
})
