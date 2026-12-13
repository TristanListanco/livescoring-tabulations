import { awardTotalText, onPodium } from "@/lib/awards";
import type { AwardStanding } from "@/lib/types";

/**
 * The desk's special awards (see awards.ts): each one's ranking, worked out on the server. Held back with the results
 * (`awards` null) until the judges have deliberated and signed.
 */
export function AwardsPanel({ awards, places, compact = false }: { awards: AwardStanding[] | null; places: number; compact?: boolean }) {
  return (
    <section aria-labelledby="awards-heading" className={`card shrink-0 ${compact ? "px-5 py-4 text-sm" : "p-5 sm:px-6"}`}>
      <h2 id="awards-heading" className={compact ? "font-semibold" : "title-sm"}>
        Special awards
      </h2>
      {awards === null ? (
        <p className="hint mt-2">They show once the judges have deliberated and signed, with the results.</p>
      ) : (
        <div className={compact ? "mt-3 space-y-5" : "mt-4 grid gap-8 md:grid-cols-2"}>
          {awards.map((award) => (
            // min-w-0: a grid item otherwise grows to a long name's full width, past the card on a phone.
            <div key={award.id} className="min-w-0">
              <h3 className="font-semibold">{award.name}</h3>
              <p className="text-sm text-prussian/70">
                {award.criteria.join(", ")} · <span className="tabular">{award.max}</span> pts
              </p>
              {!award.complete && <p className="mt-1 text-sm text-prussian/70">Not every judge has given these points yet: the standing so far.</p>}
              <ol aria-label={`${award.name} standing`} className="mt-2 divide-y divide-line">
                {award.rows
                  .filter((r) => r.total !== null)
                  .map((r) => (
                    <li
                      key={r.entryId}
                      data-podium={onPodium(r.rank) || undefined}
                      className={`flex items-baseline gap-3 py-1.5 ${onPodium(r.rank) ? "-mx-2 rounded-md border-transparent bg-wash px-2 font-semibold" : ""}`}
                    >
                      <span className="tabular w-8 shrink-0 font-semibold">{r.rank}</span>
                      <span className="min-w-0 flex-1 truncate">
                        <span className="tabular text-prussian/70">No. {r.number}</span> {r.name}
                      </span>
                      <span className="tabular font-semibold">{awardTotalText(r.total, places)}</span>
                    </li>
                  ))}
              </ol>
              {award.rows.every((r) => r.total === null) && <p className="hint mt-1">No points in yet.</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
