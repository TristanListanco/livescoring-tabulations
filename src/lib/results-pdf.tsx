import "server-only";
import { Document, Font, Image, Page, Path, StyleSheet, Svg, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { CorrectionView } from "./corrections";
import type { EntryDetails, EntryField } from "./entry-details";
import { placeTitle, type StandingRow } from "./pageant";
import { eventDeductions, formatBound, formatScore, isWithdrawn, judgeSheet, rankEntries, rowAverageText, scoreText, type JudgeSheetRow } from "./scoring";
import type { JudgeNote } from "./data";
import { SIGNATURE_BOX } from "./deliberation";
import { listNames } from "./names";
import { applyTieBreaks, breakFor, ordinal, tiesIn } from "./ties";
import type { AwardStanding, Board, Deduction, Judge, JudgeSignature, Round, Signatory } from "./types";
import { awardTotalText, onPodium } from "./awards";
import { INTER_DISPLAY_LIGHT, INTER_ITALIC, INTER_REGULAR, INTER_SEMIBOLD } from "./pdf-fonts";

// Names wrap at spaces only; the default splits them mid-word ("Vil-lanueva").
Font.registerHyphenationCallback((word) => [word]);

// The panel's typeface, in the weights its pages use: light titles (in the display cut, as on screen), regular text,
// semibold for what stands out.
Font.register({
  family: "Inter",
  fonts: [
    { src: INTER_DISPLAY_LIGHT, fontWeight: 300 },
    { src: INTER_REGULAR, fontWeight: 400 },
    { src: INTER_SEMIBOLD, fontWeight: 600 },
    { src: INTER_ITALIC, fontWeight: 400, fontStyle: "italic" },
  ],
});

const C = {
  prussian: "#0b2545",
  regal: "#134074",
  powder: "#8da9c4",
  mint: "#eef4ed",
  podium: "#e3ebf2",
  line: "#c8d6e2",
  muted: "#4b5f78",
};

const s = StyleSheet.create({
  page: { paddingTop: 40, paddingBottom: 56, paddingHorizontal: 40, fontFamily: "Inter", fontSize: 9.5, color: C.prussian },
  header: { flexDirection: "row", alignItems: "flex-start", gap: 14 },
  photo: { width: 52, height: 52, borderRadius: 26, objectFit: "cover" },
  headerText: { flexGrow: 1, flexBasis: 0 },
  topRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  eyebrow: { fontWeight: 600, fontSize: 9, color: C.regal },
  // As the panel's page titles: large and light, set a little tight.
  title: { fontWeight: 300, fontSize: 26, lineHeight: 1.15, letterSpacing: -0.26, marginTop: 6 },
  subtitle: { fontWeight: 400, fontSize: 14, marginTop: 3, color: C.regal },
  place: { marginTop: 3, color: C.muted },
  byline: { fontWeight: 600, fontSize: 12, marginTop: 8 },
  bylineRole: { fontWeight: 400, color: C.muted },
  meta: { marginTop: 6, color: C.muted, maxWidth: 480 },
  table: { marginTop: 22 },
  // As the panel's tables: small muted headings over a hairline, hairlines between the rows.
  headRow: { flexDirection: "row", borderBottomWidth: 0.75, borderBottomColor: C.prussian, color: C.muted, fontWeight: 600, fontSize: 8 },
  row: { flexDirection: "row", borderBottomWidth: 0.75, borderBottomColor: C.line, alignItems: "center" },
  // A judge's score sheet row: the scores, with a correction to one under them.
  sheetRow: { borderBottomWidth: 0.75, borderBottomColor: C.line },
  sheetCells: { flexDirection: "row", alignItems: "center" },
  note: { marginLeft: 46, marginRight: 6, marginTop: -3, marginBottom: 7, fontStyle: "italic", fontSize: 9, color: C.muted },
  podiumRow: { backgroundColor: C.podium, fontWeight: 600 },
  cell: { paddingVertical: 7, paddingHorizontal: 6 },
  rank: { width: 42 },
  /** A final placement's title ("2nd Runner-up"). */
  placeTitle: { width: 84 },
  number: { width: 34, color: C.muted },
  entry: { flexGrow: 3, flexBasis: 0 },
  detail: { flexGrow: 2, flexBasis: 0, color: C.muted },
  judge: { flexGrow: 1, flexBasis: 0, textAlign: "center" },
  // Wide enough for "100.0000%" at four decimal places.
  average: { width: 72, textAlign: "right", fontWeight: 600 },
  // As the panel's section titles: a size up from the text, and regular.
  sectionTitle: { fontWeight: 400, fontSize: 14, letterSpacing: -0.2, marginTop: 30 },
  sectionNote: { marginTop: 3, color: C.muted },
  // The sign-off: a group to a row (the judges, then the signatories, under Certified correct), each name under its line.
  signOff: { marginTop: 30 },
  signGroup: { marginTop: 18 },
  signGroupTitle: { fontWeight: 600, fontSize: 9, color: C.muted, letterSpacing: 0.3 },
  signatures: { flexDirection: "row", flexWrap: "wrap" },
  signature: { width: "33.33%", paddingRight: 24, marginTop: 14 },
  // What's above the name, on its line: a drawn signature, "(Sgd.)", or nothing, to sign on paper. Always this tall, so
  // every name in a row lines up.
  signMark: { height: 34, justifyContent: "flex-end", alignItems: "flex-start", borderBottomWidth: 0.75, borderBottomColor: C.prussian, paddingBottom: 3 },
  signName: { fontWeight: 600, marginTop: 5, textTransform: "uppercase", letterSpacing: 0.2 },
  signed: { fontStyle: "italic" },
  signRole: { color: C.muted, marginTop: 2 },
  // A judge's drawn signature, at the width of a short signature line (600 × 200, scaled).
  drawn: { width: 105, height: 35, marginBottom: -6 },
  // Narrower than the total: "−12.50" at two decimal places.
  deducted: { width: 64, textAlign: "right" },
  deductionRow: { flexDirection: "row", gap: 8, marginTop: 4 },
  deductionWho: { width: 150, fontWeight: 600 },
  deductionWhy: { flexGrow: 1, flexBasis: 0 },
  deductionPoints: { width: 90, textAlign: "right", color: C.muted },
  footer: { position: "absolute", bottom: 26, left: 40, right: 40, flexDirection: "row", justifyContent: "space-between", fontSize: 8, color: C.muted },
  // A long label wraps rather than running into the page number.
  footerLabel: { flexGrow: 1, flexShrink: 1, flexBasis: 0, marginRight: 16 },
  // Page numbers are filled in after the layout, which can't measure them: room for "· Page 10 of 12".
  footerPage: { width: 72 },
  footerEnd: { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 3 },
  // A judge's notes: each entry in running order, beside what they noted on it.
  noteEntryNumber: { fontWeight: 400, color: C.muted },
  noteRow: { flexDirection: "row", gap: 12, paddingVertical: 7, borderBottomWidth: 0.75, borderBottomColor: C.line },
  noteEntry: { width: 170, fontWeight: 600 },
  noteBody: { flexGrow: 1, flexBasis: 0 },
});

/** The organizer as printed on the sheet: their name and photo (JPEG bytes). */
export type ReportOrganizer = { name: string; photo: Buffer | null };
/** An event's entry details for the results: the fields, and each entry's values by entry id. */
export type EntryDetailsSheet = { fields: EntryField[]; byEntry: Record<string, EntryDetails> };

/**
 * `signatures`: the judges' signatures from the deliberation (an event without live scoring); absent otherwise.
 * `signatories`: the
 * activity's signature lines (the Board of Tabulators and whoever else signs its results).
 */
type ReportInfo = {
  generatedAt: string;
  organizer: ReportOrganizer | null;
  signatories?: Signatory[];
  signatures?: JudgeSignature[] | null;
};

/**
 * The sheet's header: the organizer's photo, what kind of sheet it is ("Official results") and the title.
 * `location`: where the activity happened, when the organizer gave it. `byline`: whose sheet it is, on a judge's score sheet. `meta`: only what the sheet needs read before its table (what
 * its marks mean); when it was generated is in the footer.
 */
function Header({
  info,
  eyebrow = "Official results",
  title,
  subtitle,
  location,
  byline,
  meta,
}: {
  info: ReportInfo;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  location?: string | null;
  byline?: React.ReactNode;
  meta?: string;
}) {
  const { organizer } = info;
  return (
    <View style={s.header}>
      {/* react-pdf's Image takes no alt text. */}
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      {organizer?.photo && <Image style={s.photo} src={{ data: organizer.photo, format: "jpg" }} />}
      <View style={s.headerText}>
        <View style={s.topRow}>
          <Text style={s.eyebrow}>{eyebrow}</Text>
        </View>
        <Text style={s.title}>{title}</Text>
        {subtitle && <Text style={s.subtitle}>{subtitle}</Text>}
        {location && <Text style={s.place}>{location}</Text>}
        {byline && <Text style={s.byline}>{byline}</Text>}
        {meta && <Text style={s.meta}>{meta}</Text>}
      </View>
    </View>
  );
}

const roleOf = (judge: Judge) => (judge.isChair ? "Chair, Board of Judges" : "Judge");

/**
 * One person on the sign-off: above their name a drawn signature or "(Sgd.)" (a judge, who signed in Tabulous) or
 * nothing (a line to sign on paper: the signatories), then their name in capitals and their role.
 */
type Signer = { key: string; name: string; role?: string | null; signed?: { drawing: string | null } };

function SignBlock({ signer }: { signer: Signer }) {
  const drawing = signer.signed?.drawing;
  return (
    <View style={s.signature}>
      <View style={s.signMark}>
        {drawing ? (
          <Svg viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`} style={s.drawn}>
            <Path d={drawing} stroke={C.prussian} strokeWidth={5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        ) : (
          signer.signed && <Text style={s.signed}>(Sgd.)</Text>
        )}
      </View>
      <Text style={s.signName}>{signer.name || " "}</Text>
      {signer.role && <Text style={s.signRole}>{signer.role}</Text>}
    </View>
  );
}

/** A group of the sign-off, its heading and its people a row at a time, kept together on one page. */
function SignGroup({ title, signers }: { title: string | null; signers: Signer[] }) {
  if (signers.length === 0) return null;
  return (
    <View style={s.signGroup} wrap={false}>
      {title && <Text style={s.signGroupTitle}>{title}</Text>}
      <View style={s.signatures}>
        {signers.map((signer) => (
          <SignBlock key={signer.key} signer={signer} />
        ))}
      </View>
    </View>
  );
}

/**
 * Who stands behind the sheet, under Certified correct: the judges (or on a judge's own score sheet that judge) on one
 * row, then the activity's signatories, who sign on paper, on the next.
 */
function SignOff({
  judges,
  signatories,
  signatures,
}: {
  judges: Board["judges"];
  signatories: Signatory[];
  /** From the deliberation: a judge who drew their signature has it above their name rather than "(Sgd.)". */
  signatures?: JudgeSignature[] | null;
}) {
  const certified: Signer[] = judges.map((j) => ({
    key: j.id,
    name: j.name,
    role: roleOf(j),
    signed: { drawing: signatures?.find((sig) => sig.judgeId === j.id && sig.method === "drawn")?.drawing ?? null },
  }));
  const tabulated: Signer[] = signatories.length
    ? signatories.map((p, i) => ({ key: `signatory-${i}`, name: p.name, role: p.designation }))
    : [{ key: "tabulator", name: "", role: "Tabulator" }];
  return (
    <View style={s.signOff}>
      <SignGroup title="Certified correct" signers={certified} />
      {/* One heading for both rows: the signatories' only when no judge signs. */}
      <SignGroup title={certified.length ? null : "Certified correct"} signers={tabulated} />
    </View>
  );
}

/** `perSheet`: count pages within each judge's sheet rather than the whole document, so each sheet stands alone. */
function Footer({ info, perSheet = false }: { info: ReportInfo; perSheet?: boolean }) {
  return (
    <View style={s.footer} fixed>
      {/* When it was made: what the sheet is, is already in its header. */}
      <Text style={s.footerLabel}>{`Generated ${info.generatedAt}`}</Text>
      <View style={s.footerEnd}>
        {/* What made the sheet, quietly: Tabulous's mark and name, before the page number. */}
        <Svg viewBox="0 0 48 48" style={{ width: 8, height: 8 }}>
          <Path d="M12 11v26M20 11v26M28 11v26M36 11v26M5.5 33.5 42.5 14.5" stroke={C.muted} strokeWidth={5} strokeLinecap="round" fill="none" />
        </Svg>
        <Text>Tabulous</Text>
        <Text
          style={s.footerPage}
          render={({ pageNumber, totalPages, subPageNumber, subPageTotalPages }) =>
            `· ${perSheet ? `Page ${subPageNumber} of ${subPageTotalPages}` : `Page ${pageNumber} of ${totalPages}`}`
          }
        />
      </View>
    </View>
  );
}

/** A correction that ended a tie in the deliberation says which: " to break the tie for 1st with Agila". */
const tieNote = (c: CorrectionView) => (c.brokeTie ? ` to break the tie for ${ordinal(c.brokeTie.place)} with ${listNames(c.brokeTie.with.map((name) => ({ name })))}` : "");

/**
 * The corrections that changed scores on a sheet: who, which entry, before and after (and the tie it broke, when it
 * broke one), why, and who decided.
 */
function CorrectionsList({ corrections }: { corrections: CorrectionView[] }) {
  if (corrections.length === 0) return null;
  return (
    <View>
      <Text style={s.sectionTitle} minPresenceAhead={48}>
        Score corrections
      </Text>
      {corrections.map((c) => (
        <View key={c.id} style={s.deductionRow} wrap={false}>
          <Text style={s.deductionWho}>{`${c.judgeName}, No. ${c.entryNumber} ${c.entryName}`}</Text>
          <Text style={s.deductionWhy}>{`${c.from} to ${c.to}${tieNote(c)}. ${c.reason}`}</Text>
          {/* Who agreed to it, where someone other than the judge did. */}
          <Text style={s.deductionPoints}>{c.decidedBy === "organizer" ? "Organizer approved" : c.decidedBy === "judge" ? "" : "Every other judge agreed"}</Text>
        </View>
      ))}
    </View>
  );
}

/** One activity's results, or one pageant sub-activity's (`part`: its name). Exported for its test. */
export function ResultsDocument({
  board,
  info,
  part,
  corrections,
  details,
  awards = [],
  parts = null,
}: {
  board: Board;
  info: ReportInfo;
  part?: string;
  corrections: CorrectionView[] | null;
  /** An event's entry details, a column each after the entry's name (see entry-details.ts). */
  details: EntryDetailsSheet | null;
  /** An event's special awards, a page each after the results (see awards.ts). */
  awards?: AwardStanding[];
  /** An event judged in parts: a column each, its points of its share, before the judges' (see partPoints). */
  parts?: { weights: { round: Round; weight: number }[]; rows: StandingRow[] } | null;
}) {
  const { activity, judges } = board;
  // Parts with their own judges (see ownJudges): no judge has a total of their own, so no judges' columns.
  const own = !!parts && judges.some((j) => !!j.parts);
  const columnJudges = own ? [] : judges;
  const fields = details?.fields ?? [];
  const pointsOf = new Map((parts?.rows ?? []).map((r) => [r.entry.id, r.points]));
  // An event's deductions, a column before the average and listed with what they were for under the table.
  const deductions = eventDeductions(board) ?? [];
  const columns = (parts?.weights.length ?? 0) + columnJudges.length + (deductions.length ? 1 : 0);
  // Each part is rounded on its own; the total adds up the exact values. A judge's column is their total over every part.
  const meta =
    [
      own
        ? "Each part’s column is its points toward the total, averaged across its own judges and rounded on its own, so a row’s parts may not add up exactly to its total."
        : parts
          ? "Each part’s column is its points toward the total, averaged across the judges and rounded on its own, so a row’s parts may not add up exactly to its total. Each judge’s column is their own total, out of 100."
          : "",
      deductions.length
        ? `Deductions come off the judges’ scores before the ${parts ? "total" : "average"}: one off the total raw score loses its points shared across the judges, one off each judge’s score all of them. Each is rounded on its own.`
        : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  // Ties broken in the deliberation are broken by corrected scores (listed with the corrections). Activities whose chair
  // put a tie in order before keep that order, listed here; any other tie shares its rank.
  const ranked = rankEntries(board.entries, judges, board.scores, activity, eventDeductions(board));
  const rows = applyTieBreaks(ranked, board.tieBreaks ?? []);
  const broken = tiesIn(ranked).flatMap((tie) => {
    const settled = breakFor(tie, board.tieBreaks ?? []);
    return settled ? [{ tie, settled }] : [];
  });
  const nameOf = new Map(board.entries.map((e) => [e.id, e.name]));
  const rowOf = new Map(rows.map((r) => [r.entry.id, r]));
  const listed = [...deductions].sort((a, b) => (rowOf.get(a.entryId)?.number ?? 0) - (rowOf.get(b.entryId)?.number ?? 0));
  const label = part ? `${activity.name}, ${part}` : activity.name;

  return (
    <Document title={`${label} results`} author="Tabulous" creator="Tabulous">
      <Page size="A4" orientation={columns + fields.length > 4 ? "landscape" : "portrait"} style={s.page}>
        <Header info={info} title={activity.name} subtitle={part} location={activity.location} meta={meta} />

        <View style={s.table}>
          <View style={s.headRow} fixed>
            <Text style={[s.cell, s.rank]}>Rank</Text>
            <Text style={[s.cell, s.number]}>No.</Text>
            <Text style={[s.cell, s.entry]}>{part ? "Candidate" : "Entry"}</Text>
            {fields.map((f) => (
              <Text key={f.id} style={[s.cell, s.detail]}>
                {f.name}
              </Text>
            ))}
            {parts?.weights.map((w) => (
              <Text key={w.round.id} style={[s.cell, s.judge]}>
                {shareLabel(w)}
              </Text>
            ))}
            {columnJudges.map((j) => (
              <Text key={j.id} style={[s.cell, s.judge]}>
                {j.name}
              </Text>
            ))}
            {deductions.length > 0 && <Text style={[s.cell, s.deducted]}>Deductions</Text>}
            <Text style={[s.cell, s.average]}>{parts ? "Total" : "Average"}</Text>
          </View>
          {rows.map((row) => (
            <View key={row.entry.id} style={row.rank !== null && row.rank <= 3 ? [s.row, s.podiumRow] : s.row} wrap={false}>
              <Text style={[s.cell, s.rank]}>{row.rank ?? "—"}</Text>
              <Text style={[s.cell, s.number]}>{row.number}</Text>
              <Text style={[s.cell, s.entry]}>{row.entry.name}</Text>
              {fields.map((f) => (
                <Text key={f.id} style={[s.cell, s.detail]}>
                  {details?.byEntry[row.entry.id]?.[f.id] ?? ""}
                </Text>
              ))}
              {parts?.weights.map((w) => (
                <Text key={w.round.id} style={[s.cell, s.judge]}>
                  {pointsText(pointsOf.get(row.entry.id)?.get(w.round.id), activity.resultDecimals)}
                </Text>
              ))}
              {columnJudges.map((j) => {
                const v = row.scores.get(j.id);
                return (
                  <Text key={j.id} style={[s.cell, s.judge]}>
                    {/* In parts, a judge's total is worked out from their scores: shown as the results are. */}
                    {parts ? pointsText(v, activity.resultDecimals) : v === undefined ? "—" : scoreText(v, activity)}
                  </Text>
                );
              })}
              {deductions.length > 0 && <Text style={[s.cell, s.deducted]}>{row.deducted ? `\u2212${row.deducted.toFixed(activity.resultDecimals)}` : "—"}</Text>}
              <Text style={[s.cell, s.average]}>{rowAverageText(row, activity)}</Text>
            </View>
          ))}
        </View>

        {listed.length > 0 && (
          <View>
            <Text style={s.sectionTitle} minPresenceAhead={48}>
              Deductions
            </Text>
            {listed.map((d) => {
              const row = rowOf.get(d.entryId);
              return (
                <View key={d.id} style={s.deductionRow} wrap={false}>
                  <Text style={s.deductionWho}>{row ? `No. ${row.number} ${row.entry.name}` : "—"}</Text>
                  <Text style={s.deductionWhy}>{`${d.reason}, ${d.perJudge ? "off each judge’s score" : "off the total raw score"}`}</Text>
                  <Text style={s.deductionPoints}>{`${formatBound(d.points)} ${d.points === 1 ? "point" : "points"}`}</Text>
                </View>
              );
            })}
          </View>
        )}
        {broken.length > 0 && (
          <View>
            <Text style={s.sectionTitle} minPresenceAhead={48}>
              Ties broken
            </Text>
            {broken.map(({ tie, settled }) => (
              <View key={tie.key} style={s.deductionRow} wrap={false}>
                <Text style={s.deductionWho}>{`Tie for ${ordinal(tie.rank)}: ${settled.entryIds.map((id) => nameOf.get(id) ?? "an entry").join(", then ")}`}</Text>
                <Text style={s.deductionWhy}>{settled.reason}</Text>
                <Text style={s.deductionPoints}>{judges.find((j) => j.id === settled.judgeId)?.name ?? "The chair"}</Text>
              </View>
            ))}
          </View>
        )}
        <CorrectionsList corrections={corrections ?? []} />
        <SignOff judges={judges} signatories={info.signatories ?? []} signatures={info.signatures} />
        <Footer info={info} />
      </Page>
      {awards.map((award) => (
        <Page key={award.id} size="A4" style={s.page}>
          <Header info={info} title={activity.name} subtitle={award.name} location={activity.location} />
          <Text style={s.sectionNote}>{`Each entry’s points on ${award.criteria.join(", ")} (${award.max} in all), each averaged across the judges, added up.`}</Text>
          <View style={s.table}>
            <View style={s.headRow} fixed>
              <Text style={[s.cell, s.rank]}>Rank</Text>
              <Text style={[s.cell, s.number]}>No.</Text>
              <Text style={[s.cell, s.entry]}>Entry</Text>
              <Text style={[s.cell, s.average]}>Points</Text>
            </View>
            {award.rows.map((row) => (
              <View key={row.entryId} style={onPodium(row.rank) ? [s.row, s.podiumRow] : s.row} wrap={false}>
                <Text style={[s.cell, s.rank]}>{row.rank ?? "—"}</Text>
                <Text style={[s.cell, s.number]}>{row.number}</Text>
                <Text style={[s.cell, s.entry]}>{row.name}</Text>
                <Text style={[s.cell, s.average]}>{awardTotalText(row.total, activity.resultDecimals)}</Text>
              </View>
            ))}
          </View>
          <Footer info={info} />
        </Page>
      ))}
    </Document>
  );
}

/**
 * Each judge's score sheet, one after another: every entry in running order with the score that judge gave it, and
 * with criteria scoring the points for each criterion. Each sheet is signed by its judge and the signatories. `part`: a
 * pageant sub-activity's name.
 */
/** One part of a judges' score sheets PDF: a board's sheets (a sub-activity's, or a part of one), and its signatures. */
type SheetSection = { board: Board; part?: string; corrected: Map<string, CorrectionView>; signatures?: JudgeSignature[] | null };

/** A judge's score sheet for one section: every entry with their score (and points per criterion), then their sign-off. */
function JudgeSheetPage({ section, judge, info }: { section: SheetSection; judge: Judge; info: ReportInfo }) {
  const { board, part, corrected } = section;
  const { activity } = board;
  const criteria = activity.scoringMode === "criteria" ? activity.criteria : [];
  const total = criteria.length === 0 ? "Score" : activity.criteriaDisplay === "ten" ? "Total (of 10)" : "Total";
  const row = (r: JudgeSheetRow) => {
    const fix = corrected.get(`${judge.id}|${r.entry.id}`);
    return (
      <View key={r.entry.id} style={s.sheetRow} wrap={false}>
        <View style={s.sheetCells}>
          <Text style={[s.cell, s.number]}>{r.number}</Text>
          <Text style={[s.cell, s.entry]}>{r.entry.name}</Text>
          {r.points.map((v, i) => (
            <Text key={criteria[i].id} style={[s.cell, s.judge]}>
              {v === null ? "—" : formatScore(v, activity.decimals)}
            </Text>
          ))}
          <Text style={[s.cell, s.average]}>{r.value === null ? "—" : scoreText(r.value, activity)}</Text>
        </View>
        {fix && (
          <Text
            style={s.note}
          >{`Corrected from ${fix.from}${tieNote(fix)}${fix.decidedBy === "judge" ? "" : fix.decidedBy === "organizer" ? " (the organizer approved)" : " (every other judge agreed)"}: ${fix.reason}`}</Text>
        )}
      </View>
    );
  };
  const rows = judgeSheet(board, judge.id);
  // The last rows go with the sign-off, so a sheet that runs over never leaves the signatures alone on a page.
  const kept = rows.slice(-2);
  return (
    <Page size="A4" orientation={criteria.length > 4 ? "landscape" : "portrait"} style={s.page}>
      <Header
        info={info}
        eyebrow="Judge’s score sheet"
        title={activity.name}
        subtitle={part}
        location={activity.location}
        byline={
          <>
            {judge.name}
            <Text style={s.bylineRole}>{`, ${roleOf(judge)}`}</Text>
          </>
        }
      />

      <View style={s.table}>
        <View style={s.headRow} fixed>
          <Text style={[s.cell, s.number]}>No.</Text>
          <Text style={[s.cell, s.entry]}>{activity.kind === "pageant" ? "Candidate" : "Entry"}</Text>
          {criteria.map((c) => (
            <Text key={c.id} style={[s.cell, s.judge]}>
              {`${c.name} (${formatBound(c.max)})`}
            </Text>
          ))}
          <Text style={[s.cell, s.average]}>{total}</Text>
        </View>
        {rows.slice(0, rows.length - kept.length).map(row)}
        <View wrap={false}>
          {kept.map(row)}
          <SignOff judges={[judge]} signatories={info.signatories ?? []} signatures={section.signatures === undefined ? info.signatures : section.signatures} />
        </View>
      </View>

      <Footer info={info} perSheet />
    </Page>
  );
}

/**
 * The judges' score sheets: a page per judge, or with several sections (a pageant sub-activity's parts) a page per
 * judge for each, a judge's pages together so each can be handed to them to check. `title`: what the whole PDF is of.
 */
function JudgeSheetsDocument({ sections, info, title, totals }: { sections: SheetSection[]; info: ReportInfo; title: string; totals?: JudgeTotals | null }) {
  const judges = [...new Map(sections.flatMap((section) => section.board.judges).map((j) => [j.id, j])).values()];
  return (
    <Document title={`${title}, judges’ score sheets`} author="Tabulous" creator="Tabulous">
      {judges.flatMap((judge) => {
        const own = sections.filter((section) => section.board.judges.some((j) => j.id === judge.id));
        const rows = totals?.byJudge.get(judge.id);
        return [
          ...own.map((section, i) => <JudgeSheetPage key={`${judge.id}-${i}`} section={section} judge={judge} info={info} />),
          ...(totals && rows && own[0] ? [<JudgeTotalsPage key={`${judge.id}-total`} section={own[0]} judge={judge} info={info} weights={totals.weights} rows={rows} />] : []),
        ];
      })}
    </Document>
  );
}

/** An event judged in parts: each judge's own points on each part and their total (see judgeTotals). */
type JudgeTotals = { weights: { round: Round; weight: number }[]; byJudge: Map<string, StandingRow[]> };

const shareLabel = (w: { round: Round; weight: number }) => `${w.round.name} (${formatBound(Math.round(w.weight * 100) / 100)}%)`;
const pointsText = (v: number | null | undefined, places: number) => (v === null || v === undefined ? "—" : v.toFixed(places));

/**
 * The last of a judge's score sheets in an event judged in parts, after their sheet for each part: each entry's points
 * on each part, the judge's score as a share of it, and their total out of 100 (their column in the results).
 */
function JudgeTotalsPage({ section, judge, info, weights, rows }: { section: SheetSection; judge: Judge; info: ReportInfo; weights: JudgeTotals["weights"]; rows: StandingRow[] }) {
  const { activity } = section.board;
  const row = (r: StandingRow) => (
    <View key={r.entry.id} style={s.row} wrap={false}>
      <Text style={[s.cell, s.number]}>{r.number}</Text>
      <Text style={[s.cell, s.entry]}>{r.entry.name}</Text>
      {weights.map((w) => (
        <Text key={w.round.id} style={[s.cell, s.judge]}>
          {pointsText(r.points.get(w.round.id), activity.resultDecimals)}
        </Text>
      ))}
      <Text style={[s.cell, s.average]}>{isWithdrawn(r.entry) ? "Withdrawn" : pointsText(r.total, activity.resultDecimals)}</Text>
    </View>
  );
  // The last rows go with the sign-off, as on each part's sheet.
  const kept = rows.slice(-2);
  return (
    <Page size="A4" orientation={weights.length > 4 ? "landscape" : "portrait"} style={s.page}>
      <Header
        info={info}
        eyebrow="Judge’s score sheet"
        title={activity.name}
        subtitle="Total"
        location={activity.location}
        meta="Each part’s column is this judge’s score as points toward their total out of 100, rounded on its own, so a row’s parts may not add up exactly to its total."
        byline={
          <>
            {judge.name}
            <Text style={s.bylineRole}>{`, ${roleOf(judge)}`}</Text>
          </>
        }
      />
      <View style={s.table}>
        <View style={s.headRow} fixed>
          <Text style={[s.cell, s.number]}>No.</Text>
          <Text style={[s.cell, s.entry]}>Entry</Text>
          {weights.map((w) => (
            <Text key={w.round.id} style={[s.cell, s.judge]}>
              {shareLabel(w)}
            </Text>
          ))}
          <Text style={[s.cell, s.average]}>Total</Text>
        </View>
        {rows.slice(0, rows.length - kept.length).map(row)}
        <View wrap={false}>
          {kept.map(row)}
          <SignOff judges={[judge]} signatories={info.signatories ?? []} signatures={section.signatures === undefined ? info.signatures : section.signatures} />
        </View>
      </View>
      <Footer info={info} perSheet />
    </Page>
  );
}

/**
 * A pageant standings sheet: the preliminary's results, a cut, or the final results. Each column is a sub-activity
 * with what it counts for; each candidate's figure there is their average as a percentage of its maximum score.
 * `placed`: the candidates who went through (or the final placements), in order, once the cut is confirmed.
 */
export type StandingsSheet = {
  /** subactivity: one sub-activity's standings, its parts as the columns. */
  kind: "preliminary" | "subactivity" | "cut" | "final";
  title: string;
  weights: { round: Round; weight: number }[];
  rows: StandingRow[];
  placed: string[] | null;
  /** Candidates whose tie was broken, marked on the sheet. */
  tieBroken: string[];
  /** Who broke it: "Ana Cruz, the chair of the board of judges,". Unset for a cut whose tie the organizer broke (before the chair did). */
  tieDecidedBy?: string;
  /** The deductions the totals take off (the preliminary's), listed under the table with their reasons. */
  deductions: Deduction[];
};

function StandingsDocument({ board, info, sheet }: { board: Board; info: ReportInfo; sheet: StandingsSheet }) {
  const { activity, judges } = board;
  const places = activity.resultDecimals;
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v.toFixed(places)}%`);
  const placed = sheet.placed ?? [];
  const placeOf = new Map(placed.map((id, i) => [id, i + 1]));
  // Placed candidates first in their confirmed order (ties broken by the chair), then the rest as ranked.
  const rows = sheet.placed ? [...sheet.rows].sort((a, b) => (placeOf.get(a.entry.id) ?? Infinity) - (placeOf.get(b.entry.id) ?? Infinity)) : sheet.rows;
  const tieBroken = new Set(sheet.placed ? sheet.tieBroken : []);
  const status = (id: string) => {
    if (sheet.kind === "preliminary" || sheet.kind === "subactivity") return null;
    if (sheet.kind === "final") return placeOf.has(id) ? placeTitle(placeOf.get(id)!) : "—";
    return placeOf.has(id) ? "Through" : "—";
  };
  const statusHead = sheet.kind === "final" ? "Place" : sheet.kind === "cut" ? "Result" : null;
  // Deductions come off the preliminary score: all of it on the preliminary's sheet, its share on a cut that counts it.
  const deducting = sheet.rows.some((r) => r.hasDeduction);
  const prelimShare = sheet.weights.filter((w) => w.round.segment === "preliminary").reduce((n, w) => n + w.weight, 0);
  // A cut counts only a share of the preliminary, so a deduction there takes less off the total than its points.
  const deductionNote =
    deducting && sheet.kind !== "preliminary"
      ? `Deductions are points off the preliminary score, which counts for ${formatBound(Math.round(prelimShare * 100) / 100)}% here, so each point takes ${formatBound(Math.round(prelimShare * 100) / 10000)} off the total.`
      : "";
  const numberOf = new Map(sheet.rows.map((r) => [r.entry.id, r]));
  const listed = [...sheet.deductions].sort((a, b) => (numberOf.get(a.entryId)?.number ?? 0) - (numberOf.get(b.entryId)?.number ?? 0));
  // Each column is rounded for the sheet; the total adds up the exact values and is rounded once, half up.
  const roundingNote =
    sheet.weights.length > 1 || deducting ? "Totals are worked out from unrounded averages, so a row’s columns may not add up to its total in the last decimal place." : "";
  const meta = [deductionNote, roundingNote, tieBroken.size ? `Candidates marked * were tied; ${sheet.tieDecidedBy ?? "the organizer"} decided their order.` : ""].filter(Boolean).join(" ");

  return (
    <Document title={`${activity.name}, ${sheet.title}`} author="Tabulous" creator="Tabulous">
      <Page size="A4" orientation={sheet.weights.length > 4 ? "landscape" : "portrait"} style={s.page}>
        <Header info={info} title={activity.name} subtitle={sheet.title} location={activity.location} meta={meta} />

        <View style={s.table}>
          <View style={s.headRow} fixed>
            {statusHead && <Text style={[s.cell, sheet.kind === "final" ? s.placeTitle : s.rank]}>{statusHead}</Text>}
            <Text style={[s.cell, s.rank]}>Rank</Text>
            <Text style={[s.cell, s.number]}>No.</Text>
            <Text style={[s.cell, s.entry]}>Candidate</Text>
            {sheet.weights.map((w) => (
              <Text key={w.round.id} style={[s.cell, s.judge]}>
                {`${w.round.name} (${formatBound(Math.round(w.weight * 100) / 100)}%)`}
              </Text>
            ))}
            {deducting && <Text style={[s.cell, s.deducted]}>Deductions</Text>}
            <Text style={[s.cell, s.average]}>Total</Text>
          </View>
          {rows.map((row) => {
            const through = placeOf.has(row.entry.id);
            return (
              <View key={row.entry.id} style={through ? [s.row, s.podiumRow] : s.row} wrap={false}>
                {statusHead && <Text style={[s.cell, sheet.kind === "final" ? s.placeTitle : s.rank]}>{status(row.entry.id)}</Text>}
                <Text style={[s.cell, s.rank]}>{row.rank === null ? "—" : `${row.rank}${tieBroken.has(row.entry.id) ? "*" : ""}`}</Text>
                <Text style={[s.cell, s.number]}>{row.number}</Text>
                <Text style={[s.cell, s.entry]}>{row.entry.name}</Text>
                {sheet.weights.map((w) => (
                  <Text key={w.round.id} style={[s.cell, s.judge]}>
                    {pct(row.parts.get(w.round.id))}
                  </Text>
                ))}
                {deducting && <Text style={[s.cell, s.deducted]}>{row.hasDeduction ? `\u2212${row.deducted.toFixed(places)}` : "—"}</Text>}
                <Text style={[s.cell, s.average]}>{isWithdrawn(row.entry) ? "Withdrawn" : pct(row.total)}</Text>
              </View>
            );
          })}
        </View>

        {deducting && listed.length > 0 && (
          <View>
            <Text style={s.sectionTitle} minPresenceAhead={48}>
              Deductions
            </Text>
            {listed.map((d) => {
              const row = numberOf.get(d.entryId);
              return (
                <View key={d.id} style={s.deductionRow}>
                  <Text style={s.deductionWho}>{row ? `No. ${row.number} ${row.entry.name}` : "—"}</Text>
                  <Text style={s.deductionWhy}>{d.reason}</Text>
                  <Text style={s.deductionPoints}>{`${formatBound(d.points)} ${d.points === 1 ? "point" : "points"}`}</Text>
                </View>
              );
            })}
          </View>
        )}

        <SignOff judges={judges} signatories={info.signatories ?? []} />
        <Footer info={info} />
      </Page>
    </Document>
  );
}

function generatedAt(timeZone?: string): string {
  let zone: string | undefined = timeZone;
  try {
    if (zone) new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    zone = undefined;
  }
  return new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short", timeZone: zone }).format(new Date());
}

/** A pageant standings sheet as a PDF. */
export function renderStandingsPdf(
  board: Board,
  sheet: StandingsSheet,
  {
    timeZone,
    organizer,
    signatories,
  }: { timeZone?: string; organizer: ReportOrganizer | null; signatories: Signatory[] },
): Promise<Buffer> {
  return renderToBuffer(<StandingsDocument board={board} sheet={sheet} info={{ generatedAt: generatedAt(timeZone), organizer, signatories }} />);
}

/** An overall's standings (see overall.ts), as the PDF lists them: each team's points in each quest, in quest order. */
export type OverallSheet = {
  name: string;
  quests: { name: string; weight: number }[];
  rows: { team: string; rank: number | null; points: (number | null)[]; total: number }[];
  /** "Final", or "Provisional: 1 of 3 quests final". */
  status: string;
};

function OverallDocument({ sheet, info }: { sheet: OverallSheet; info: ReportInfo }) {
  const points = (n: number | null) => (n === null ? "—" : n.toFixed(2));
  const meta = `${sheet.status}. A team’s points in a quest: its weight × the team’s entry’s result ÷ the quest’s maximum.`;
  return (
    <Document title={`${sheet.name}, overall standings`} author="Tabulous" creator="Tabulous">
      <Page size="A4" orientation={sheet.quests.length > 4 ? "landscape" : "portrait"} style={s.page}>
        <Header info={info} title={sheet.name} subtitle="Overall standings" meta={meta} />
        <View style={s.table}>
          <View style={s.headRow} fixed>
            <Text style={[s.cell, s.rank]}>Rank</Text>
            <Text style={[s.cell, s.entry]}>Team</Text>
            {sheet.quests.map((q, i) => (
              <Text key={i} style={[s.cell, s.judge]}>
                {`${q.name} (${formatBound(q.weight)}%)`}
              </Text>
            ))}
            <Text style={[s.cell, s.average]}>Total</Text>
          </View>
          {sheet.rows.map((row, i) => (
            <View key={i} style={s.row} wrap={false}>
              <Text style={[s.cell, s.rank]}>{row.rank === null ? "—" : String(row.rank)}</Text>
              <Text style={[s.cell, s.entry]}>{row.team}</Text>
              {row.points.map((p, j) => (
                <Text key={j} style={[s.cell, s.judge]}>
                  {points(p)}
                </Text>
              ))}
              <Text style={[s.cell, s.average]}>{points(row.total)}</Text>
            </View>
          ))}
        </View>
      </Page>
    </Document>
  );
}

export function renderOverallPdf(sheet: OverallSheet, { timeZone, organizer }: { timeZone?: string; organizer: ReportOrganizer | null }): Promise<Buffer> {
  return renderToBuffer(<OverallDocument sheet={sheet} info={{ generatedAt: generatedAt(timeZone), organizer }} />);
}

/** Results as a PDF: an event's, or (with `part`, its name) one pageant sub-activity's. */
/** `corrections`: the applied corrections to this sheet's scores; null before migration 019. */
export function renderResultsPdf(
  board: Board,
  {
    timeZone,
    organizer,
    signatories,
    part,
    corrections = null,
    signatures = null,
    details = null,
    awards = [],
    parts = null,
  }: {
    timeZone?: string;
    organizer: ReportOrganizer | null;
    signatories: Signatory[];
    part?: string;
    corrections?: CorrectionView[] | null;
    signatures?: JudgeSignature[] | null;
    details?: EntryDetailsSheet | null;
    awards?: AwardStanding[];
    parts?: { weights: { round: Round; weight: number }[]; rows: StandingRow[] } | null;
  },
): Promise<Buffer> {
  return renderToBuffer(
    <ResultsDocument
      board={board}
      part={part}
      corrections={corrections}
      details={details}
      awards={awards}
      parts={parts}
      info={{ generatedAt: generatedAt(timeZone), organizer, signatories, signatures }}
    />,
  );
}

/**
 * The judges' score sheets that go with a results sheet: an event's, or (with `part`) one pageant sub-activity's.
 * `corrections`: applied corrections to these scores; each corrected score says what it was and why. The judges' notes
 * are a PDF of their own (renderNotesPdf).
 */
export function renderJudgeSheetsPdf(
  board: Board,
  {
    timeZone,
    organizer,
    signatories,
    part,
    corrections = [],
    signatures = null,
    parts,
    totals = null,
  }: {
    timeZone?: string;
    organizer: ReportOrganizer | null;
    signatories: Signatory[];
    part?: string;
    corrections?: CorrectionView[];
    signatures?: JudgeSignature[] | null;
    /** A pageant sub-activity in parts: each part's board, name, corrections and signatures, in order. */
    parts?: { board: Board; part: string; corrections: CorrectionView[]; signatures: JudgeSignature[] | null }[];
    /** An event judged in parts: each judge's totals, a sheet after their parts' (see judgeTotals). */
    totals?: JudgeTotals | null;
  },
): Promise<Buffer> {
  const corrected = (list: CorrectionView[]) => new Map(list.map((c) => [`${c.judgeId}|${c.entryId}`, c]));
  const sections: SheetSection[] = parts
    ? parts.map((p) => ({ board: p.board, part: p.part, corrected: corrected(p.corrections), signatures: p.signatures }))
    : [{ board, part, corrected: corrected(corrections) }];
  return renderToBuffer(
    <JudgeSheetsDocument
      sections={sections}
      title={part ? `${board.activity.name}, ${part}` : board.activity.name}
      totals={totals}
      info={{ generatedAt: generatedAt(timeZone), organizer, signatories, signatures }}
    />,
  );
}

/**
 * The judges' notes, a PDF of their own, laid out like the judges' score sheets: a page for each judge, with every entry
 * in running order and what they noted on it. Under the organizer's logo, as the results are. For the organizer's
 * reference, not part of the results, so it has no signatures.
 */
function NotesDocument({ board, notes, info }: { board: Board; notes: JudgeNote[]; info: ReportInfo }) {
  const { activity, judges } = board;
  const noun = activity.kind === "pageant" ? "candidate" : "entry";
  const entries = [...board.entries].sort((a, b) => a.position - b.position).map((entry, i) => ({ entry, number: entry.number ?? i + 1 }));

  return (
    <Document title={`${activity.name}, judges’ notes`} author="Tabulous" creator="Tabulous">
      {judges.map((judge) => {
        const mine = new Map(notes.filter((n) => n.judgeId === judge.id).map((n) => [n.entryId, n.body]));
        return (
          <Page key={judge.id} size="A4" style={s.page}>
            <Header
              info={info}
              eyebrow="Judge’s notes"
              title={activity.name}
              location={activity.location}
              byline={
                <>
                  {judge.name}
                  <Text style={s.bylineRole}>{`, ${roleOf(judge)}`}</Text>
                </>
              }
              meta="For the organizer’s reference, not part of the results."
            />
            {mine.size === 0 && <Text style={s.sectionNote}>{`${judge.name} didn’t write a note on any ${noun}.`}</Text>}
            {entries.map(({ entry, number }) => (
              <View key={entry.id} style={s.noteRow} wrap={false}>
                <Text style={s.noteEntry}>
                  <Text style={s.noteEntryNumber}>{`No. ${number}  `}</Text>
                  {entry.name}
                </Text>
                <Text style={mine.has(entry.id) ? s.noteBody : [s.noteBody, { color: C.muted }]}>{mine.get(entry.id) ?? "No note."}</Text>
              </View>
            ))}
            <Footer info={info} />
          </Page>
        );
      })}
    </Document>
  );
}

/** The judges' notes on an activity's entries as a PDF (see NotesDocument). */
export function renderNotesPdf(
  board: Board,
  notes: JudgeNote[],
  { timeZone, organizer }: { timeZone?: string; organizer: ReportOrganizer | null },
): Promise<Buffer> {
  return renderToBuffer(<NotesDocument board={board} notes={notes} info={{ generatedAt: generatedAt(timeZone), organizer }} />);
}
