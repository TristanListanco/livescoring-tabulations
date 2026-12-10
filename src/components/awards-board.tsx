import { awardTotalText } from "@/lib/awards";
import type { AwardStanding } from "@/lib/types";

/**
 * The live results' special awards, once the results are out (see awards.ts): each one's standing, its points added
 * up from the criteria it counts. Only those every judge has given all their points for.
 */
export function AwardsBoard({ awards, places }: { awards: AwardStanding[]; places: number }) {
  const shown = awards.filter((a) => a.complete);
  if (!shown.length) return null;
  return (
    <section aria-labelledby="awards-heading" className="mx-auto mt-14 w-full max-w-[120rem] px-6">
      <h2 id="awards-heading" className="text-[clamp(1.5rem,2.6vw,2.5rem)] font-light tracking-[-0.01em]">
        Special awards
      </h2>
      <div className="mt-6 grid gap-x-10 gap-y-10 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((award) => (
          <div key={award.id}>
            <h3 className="text-[clamp(1.1rem,1.5vw,1.5rem)] font-semibold">{award.name}</h3>
            <p className="mt-1 text-[clamp(0.9rem,1vw,1.05rem)] text-powder">{award.criteria.join(", ")}</p>
            <ol aria-label={`${award.name} standing`} className="mt-3 divide-y divide-powder/15 border-y border-powder/15">
              {award.rows
                .filter((r) => r.total !== null)
                .map((r) => (
                  <li key={r.entryId} className="flex items-baseline gap-4 py-2.5 text-[clamp(1rem,1.15vw,1.25rem)]">
                    <span className="tabular w-8 shrink-0 font-bold">{r.rank}</span>
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    <span className="tabular font-semibold">{awardTotalText(r.total, places)}</span>
                  </li>
                ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}
