import { awardTotalText, onPodium } from "@/lib/awards";
import type { AwardStanding } from "@/lib/types";

/**
 * The live results' special awards, once the results are out (see awards.ts): each one's standing, its points added
 * up from the criteria it counts, its top three on the main board's podium colours. Only those every judge has given
 * all their points for. On a stage (see useStage),
 * where the page is one screen, they're a strip under the board with each award's top three, the board paging through
 * the height left.
 */
export function AwardsBoard({ awards, places, stage = false }: { awards: AwardStanding[]; places: number; stage?: boolean }) {
  const shown = awards.filter((a) => a.complete);
  if (!shown.length) return null;
  return (
    <section
      aria-labelledby="awards-heading"
      className={`mx-auto w-full max-w-[120rem] px-6 ${stage ? "max-h-[30vh] shrink-0 overflow-hidden pt-[2.5vh] pb-[3vh]" : "mt-14"}`}
      style={stage ? { fontSize: "max(0.875rem, min(1.1vw, 2vh))" } : undefined}
    >
      <h2 id="awards-heading" className={stage ? "sr-only" : "text-[clamp(1.5rem,2.6vw,2.5rem)] font-light tracking-[-0.01em]"}>
        Special awards
      </h2>
      <div className={stage ? "grid grid-cols-[repeat(auto-fit,minmax(14em,1fr))] gap-x-[2.5vw]" : "mt-6 grid gap-x-10 gap-y-10 md:grid-cols-2 xl:grid-cols-3"}>
        {shown.map((award) => (
          <div key={award.id} className="min-w-0">
            <h3 className={stage ? "truncate font-semibold text-powder" : "text-[clamp(1.1rem,1.5vw,1.5rem)] font-semibold"}>{award.name}</h3>
            {!stage && <p className="mt-1 text-[clamp(0.9rem,1vw,1.05rem)] text-powder">{award.criteria.join(", ")}</p>}
            <ol aria-label={`${award.name} standing`} className={`space-y-1 ${stage ? "mt-[0.8vh]" : "mt-3"}`}>
              {award.rows
                .filter((r) => r.total !== null)
                .slice(0, stage ? 3 : undefined)
                .map((r) => (
                  <li
                    key={r.entryId}
                    data-podium={onPodium(r.rank) || undefined}
                    className={`flex items-baseline rounded-lg ${r.rank === 1 ? "bg-regal font-semibold" : onPodium(r.rank) ? "bg-oxford font-semibold" : ""} ${stage ? "gap-[0.8em] px-[0.6em] py-[0.5vh]" : "gap-4 px-3 py-2.5 text-[clamp(1rem,1.15vw,1.25rem)]"}`}
                  >
                    <span className="tabular w-[1.6em] shrink-0 font-bold">{r.rank}</span>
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
