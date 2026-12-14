import Link from "next/link";
import { TallyGate } from "@/components/brand";

/**
 * A list with nothing in it (Activities, Organizers): Tabulous's tally gate drawn large, a stroke at a time with the
 * slash that counts the fifth last, over the page's title type, and the way to start (`href`).
 */
export function EmptyList({ title, action, href }: { title: string; action: string; href: string }) {
  return (
    <section aria-labelledby="empty-title" className="card mt-10 flex flex-col items-center px-6 py-16 text-center sm:py-24">
      <TallyGate className="size-28 sm:size-36" strokes="text-powder" slash="text-regal" />
      <h2 id="empty-title" className="title mt-8">
        {title}
      </h2>
      <Link href={href} className="btn btn-primary mt-8">
        {action}
      </Link>
    </section>
  );
}
