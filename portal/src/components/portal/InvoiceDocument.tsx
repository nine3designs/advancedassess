import { invoiceTotals, money, type LineItem } from "@/lib/format";

type Any = any;

const PETROL = "#174B50";
const PORCELAIN = "#F5F1E8";
const MIST = "#B3C3C4";
const PAPER = "#DCDFDA";
const INK = "#131717";
const SIGNATURE_URL = "/branding/nine3-signature.png";

/* Advanced Assessment & Solutions palette — taken from Nat's Word templates (invoice + timesheet) */
const AAS_NAVY = "#162D47";
const AAS_SOFT = "#F2F5F8";
const AAS_SLATE = "#4B5E71";
const AAS_GOLD = "#FFC260";
const AAS_LINE = "#D9E0E7";
const AAS_EMAIL = "jermaine@advancedassessmentandsolutions.co.uk";
const AAS_WEB = "advancedassessmentandsolutions.co.uk";

function dmy(d?: string | null) {
  if (!d) return "";
  const x = new Date(d.length === 10 ? d + "T00:00:00" : d);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(x.getDate())}/${p(x.getMonth() + 1)}/${String(x.getFullYear()).slice(2)}`;
}

function lineDesc(s?: string | null) {
  return (s || "·").replace(/^Design & admin support\s*·\s*/i, "");
}

export function InvoiceDocument({ inv, jermBank, extra }: { inv: Any; jermBank?: Any; extra?: Any }) {
  const isJermInv = String(inv?.number ?? "").startsWith("JS-");
  if (isJermInv) return <AasInvoice inv={inv} extra={extra} />;
  const t = invoiceTotals((inv.items ?? []) as LineItem[], inv.tax_rate);
  return (
    <div
      className="invoice-doc relative mx-auto w-full max-w-[820px] overflow-hidden bg-white shadow-sm"
      style={{ fontFamily: "'Montserrat', sans-serif", color: PETROL, minHeight: 1120 }}
    >
      {/* background bands */}
      <div className="absolute inset-x-0 top-0" style={{ height: 300, background: PETROL }} />
      <div className="absolute inset-x-0" style={{ top: 300, bottom: 48, background: MIST }} />

      {/* teal header */}
      <div className="relative z-10 flex items-start justify-between px-10 pt-10">
        {isJermInv ? (
          <div className="text-white">
            <p className="text-[24px] font-bold leading-tight">Jermaine Smith</p>
            <p className="text-sm text-white/85">Associate Assessor · Self-employed</p>
          </div>
        ) : (
          <img src="/branding/nine3-wordmark-light.png" alt="Nine3 Designs" className="h-16 w-auto" />
        )}
        <div className="text-right text-white">
          <p className="text-[26px] font-bold leading-tight">{inv.clientName ?? "·"}</p>
          {inv.clientCompany && <p className="text-sm text-white/85">{inv.clientCompany}</p>}
          {inv.clientEmail && <p className="text-sm text-white/85">{inv.clientEmail}</p>}
        </div>
      </div>

      {/* cream card with angled top-right cut */}
      <div className="relative z-10 mx-10 mt-12 rounded-[28px]" style={{ background: PORCELAIN }}>
        <svg className="absolute right-0 top-0" style={{ width: "38%", height: 118, display: "block" }} viewBox="0 0 100 118" preserveAspectRatio="none" aria-hidden="true">
          <polygon points="0,0 100,0 100,118" fill={PETROL} />
        </svg>
        <div className="relative px-10 pb-8 pt-9">
          <h1 className="text-[56px] font-bold leading-none tracking-tight" style={{ color: PETROL, fontFamily: "'Montserrat', sans-serif", fontWeight: 800 }}>
            INVOICE
          </h1>

          <div className="mt-6 grid grid-cols-[1.2fr_1fr] items-end gap-6 text-[15px]">
            <div>
              <p className="font-bold tracking-wide">PAYABLE TO : {isJermInv ? "JERMAINE SMITH" : "NINE3 DESIGNS"}</p>
              <p className="mt-3 font-bold tracking-wide">BANK DETAILS</p>
              <p className="mt-1">SORT CODE:</p>
              <p className="font-semibold">{isJermInv ? (jermBank?.sort_code ?? "(to be confirmed)") : "04-03-33"}</p>
              <p className="mt-1">ACCOUNT NUMBER:</p>
              <p className="font-semibold">{isJermInv ? (jermBank?.account_number ?? "(to be confirmed)") : "40426946"}</p>
              {isJermInv && !jermBank?.account_number && (
                <p className="mt-2 text-[12px] italic" style={{ color: INK }}>Bank details to follow — payment details will be confirmed before this invoice is due.</p>
              )}
            </div>
            <div className="pb-1 text-right">
              <p><span className="font-semibold">DATE OF INVOICE:</span> {dmy(inv.issue_date)}</p>
              <p className="mt-1"><span className="font-semibold">REFERENCE:</span> {inv.number}</p>
            </div>
          </div>

          {/* items table */}
          <div className="mt-7">
            <div className="grid grid-cols-[1fr_90px_110px] items-center text-[13px] font-bold tracking-[0.15em] text-white" style={{ background: INK, minHeight: 46 }}>
              <span className="pl-6">DESCRIPTION</span>
              <span className="text-center">TIME (HRS)</span>
              <span className="pr-6 text-right">AMOUNT</span>
            </div>
            <div style={{ background: PAPER, minHeight: 330 }}>
              {((inv.items ?? []) as LineItem[]).map((i, k) => (
                <div key={k} className="grid grid-cols-[1fr_90px_110px] items-start px-6 py-3 text-[14px]">
                  <span className="whitespace-pre-wrap pr-4">{lineDesc(i.description)}</span>
                  <span className="text-center">{i.quantity}</span>
                  <span className="text-right font-semibold">{money(Number(i.quantity) * Number(i.rate))}</span>
                </div>
              ))}
            </div>
          </div>

          {/* totals */}
          <div className="avoid-break mt-7 ml-auto w-[62%] space-y-3 text-[15px]">
            {Number(inv.tax_rate) > 0 && (
              <div className="flex items-end justify-end gap-3">
                <span className="font-bold tracking-wide">VAT ({inv.tax_rate}%):</span>
                <span className="inline-block w-40 border-b-2 text-right font-bold" style={{ borderColor: PETROL }}>{money(t.tax)}</span>
              </div>
            )}
            <div className="flex items-end justify-end gap-3">
              <span className="font-bold tracking-wide">GRAND TOTAL:</span>
              <span className="inline-block w-44 border-b-2 text-right font-bold" style={{ borderColor: PETROL }}>{money(t.total)}</span>
            </div>
          </div>

          {/* notes */}
          <div className="avoid-break mt-10">
            <p className="text-[15px] font-bold tracking-wide">NOTES:</p>
            {inv.notes && <p className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed">{inv.notes}</p>}
          </div>

          {/* terms + signature */}
          <div className="avoid-break mt-10 flex items-end justify-between gap-6">
            <div className="max-w-[62%]">
              <p className="text-[15px] font-bold">Terms and Conditions:</p>
              <p className="mt-1 text-[14px] italic leading-relaxed">
                Payment due within <span className="font-bold not-italic">7 days</span> of receipt of invoice. Overdue payments will incur statutory interest charged at 8% of the invoice total plus the Bank of England base rate and a £50.00 Compensation Charge
              </p>
            </div>
            <img src={SIGNATURE_URL} alt="" className="mb-1 h-28 w-auto shrink-0" />
          </div>
        </div>
      </div>

      {/* footer on mist */}
      <div className="relative z-10 py-6 text-center text-[14px]" style={{ color: PETROL }}>
        e: hello@nine3designs.co.uk
      </div>
    </div>
  );
}

/* ---------- Advanced Assessment & Solutions invoice (Jermaine's invoices — mirrors the Word template) ---------- */
export function AasInvoice({ inv, extra }: { inv: Any; extra?: Any }) {
  const items = (inv.items ?? []) as LineItem[];
  const t = invoiceTotals(items, inv.tax_rate);
  const family = String(extra?.family ?? "").trim();
  const court = String(extra?.court ?? "").trim();
  const issuedTo = String(inv.clientName || inv.clientCompany || "Advanced Assessment & Solutions");
  const contact = inv.clientName && inv.clientCompany ? String(inv.clientCompany) : "";
  const assessment = String(extra?.assessment ?? "").trim() || (family ? `Assessment and admin support · ${family}` : "Assessment and admin support");
  const meta: [string, string][] = [
    ["REFERENCE NO.", String(inv.number ?? "")],
    ["INVOICE DATE", dmy(inv.issue_date)],
    ["DUE DATE", dmy(inv.due_date)],
  ];
  if (family) meta.push(["FAMILY NAME", family]);
  if (court) meta.push(["COURT REF.", court]);
  return (
    <div
      className="invoice-doc relative mx-auto w-full max-w-[820px] overflow-hidden bg-white shadow-sm"
      style={{ fontFamily: "Arial, Helvetica, sans-serif", color: AAS_NAVY, minHeight: 1120 }}
    >
      {/* navy header with wordmark */}
      <div className="flex items-start justify-between px-10 py-8" style={{ background: AAS_NAVY }}>
        <div>
          <p className="text-[13px] font-bold leading-[1.5] tracking-[0.3em] text-white" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>ADVANCED ASSESSMENT</p>
          <p className="text-[13px] font-bold leading-[1.5] tracking-[0.3em] text-white" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>
            <span style={{ color: AAS_GOLD }}>&amp;</span> SOLUTIONS
          </p>
        </div>
        <p className="text-[30px] font-bold leading-none text-white" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>INVOICE</p>
      </div>

      {/* issued to + reference block */}
      <div className="grid grid-cols-2 gap-8 px-10 py-7" style={{ background: AAS_SOFT }}>
        <div>
          <p className="text-[10px] font-bold tracking-[0.22em]" style={{ color: AAS_SLATE }}>ISSUED TO</p>
          <p className="mt-2 text-[16px] font-bold leading-snug">{issuedTo}</p>
          {contact ? <p className="text-[14px]">{contact}</p> : null}
          {inv.clientEmail ? <p className="text-[13px]" style={{ color: AAS_SLATE }}>{inv.clientEmail}</p> : null}
        </div>
        <div className="space-y-2">
          {meta.map(([k, v]) => (
            <div key={k} className="flex items-baseline gap-3 text-[13px]">
              <span className="w-36 flex-none text-[10px] font-bold tracking-[0.18em]" style={{ color: AAS_SLATE }}>{k}</span>
              <span className="font-semibold">{v}</span>
            </div>
          ))}
        </div>
      </div>

      {/* type of assessment */}
      <div className="px-10 pt-8">
        <h2 className="text-[12px] font-bold tracking-[0.16em]">TYPE OF ASSESSMENT AND OF WHOM</h2>
        <p className="mt-1.5 text-[14px]" style={{ color: AAS_SLATE }}>{assessment}</p>
      </div>

      {/* description / amount table */}
      <div className="px-10 pt-6">
        <table className="w-full border-collapse text-[14px]">
          <thead>
            <tr style={{ background: AAS_NAVY, color: "#fff" }}>
              <th className="px-4 py-3 text-left text-[10px] font-bold tracking-[0.2em]">DESCRIPTION</th>
              <th className="w-32 px-4 py-3 text-right text-[10px] font-bold tracking-[0.2em]">AMOUNT</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i, k) => (
              <tr key={k} style={{ borderBottom: `1px solid ${AAS_LINE}` }}>
                <td className="px-4 py-3 align-top">
                  <p className="leading-snug">{lineDesc(i.description)}</p>
                  {Number(i.quantity || 0) === 1 ? null : (
                    <p className="mt-1 text-[12px]" style={{ color: AAS_SLATE }}>{Number(i.quantity || 0)} hrs</p>
                  )}
                </td>
                <td className="px-4 py-3 text-right align-top font-semibold">{money(Number(i.quantity || 0) * Number(i.rate || 0))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* subtotal / VAT / total due */}
      <div className="flex justify-end px-10 pt-5">
        <table className="w-[54%] text-[14px]">
          <tbody>
            <tr style={{ borderBottom: `1px solid ${AAS_LINE}` }}>
              <td className="py-2" style={{ color: AAS_SLATE }}>Subtotal</td>
              <td className="py-2 text-right font-semibold">{money(t.subtotal)}</td>
            </tr>
            <tr style={{ borderBottom: `1px solid ${AAS_LINE}` }}>
              <td className="py-2" style={{ color: AAS_SLATE }}>VAT ({Number(inv.tax_rate || 0)}%)</td>
              <td className="py-2 text-right font-semibold">{money(t.tax)}</td>
            </tr>
            <tr>
              <td className="py-3 text-[15px] font-bold">Total Due</td>
              <td className="py-3 text-right text-[16px] font-bold">{money(t.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* payment details */}
      <div className="px-10 pt-8">
        <h2 className="text-[12px] font-bold tracking-[0.16em]">PAYMENT DETAILS</h2>
        <div className="mt-3 grid grid-cols-2 gap-8 text-[13px]" style={{ background: AAS_SOFT }}>
          <div className="px-5 py-4">
            <p className="font-bold">Starling Business</p>
            <p className="mt-0.5">Advanced Assessment &amp; Solutions Limited</p>
            <p className="mt-2">Sort code <span className="font-bold">60-83-71</span></p>
            <p>Account number <span className="font-bold">25543935</span></p>
          </div>
          <div className="px-5 py-4" style={{ color: AAS_SLATE }}>
            {extra?.address ? <p>{String(extra.address)}</p> : null}
            {extra?.vat ? <p className="mt-1">VAT registration no. {String(extra.vat)}</p> : null}
          </div>
        </div>
        <p className="mt-4 text-[13px]" style={{ color: AAS_SLATE }}>
          <span className="font-bold" style={{ color: AAS_NAVY }}>Payment terms</span> · Payment is due within 14 days of the invoice date. Late payments may be subject to a 5% fee.
        </p>
      </div>

      {/* footer */}
      <div className="mt-10 flex items-center justify-between px-10 py-5 text-[12px]" style={{ background: AAS_NAVY, color: "#fff" }}>
        <span><span style={{ color: AAS_GOLD }}>E</span> {AAS_EMAIL}</span>
        <span><span style={{ color: AAS_GOLD }}>W</span> {AAS_WEB}</span>
      </div>
    </div>
  );
}

/* ---------- Advanced Assessment & Solutions timesheet (Jermaine) ---------- */
function hmm(mins: number) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

export function AasTimesheet({ rows, from, to, by }: { rows: { date: string; caseTitle: string; task: string; notes?: string; minutes: number }[]; from: string; to: string; by?: string }) {
  const total = rows.reduce((s, r) => s + Number(r.minutes || 0), 0);
  const pad = Math.max(0, 12 - rows.length);
  const dmyKey = (k: string) => { const x = new Date(k.length === 10 ? k + "T00:00:00" : k); const p = (n: number) => String(n).padStart(2, "0"); return `${p(x.getDate())}/${p(x.getMonth() + 1)}/${x.getFullYear()}`; };
  return (
    <div
      className="invoice-doc relative mx-auto w-full max-w-[820px] overflow-hidden bg-white shadow-sm"
      style={{ fontFamily: "Arial, Helvetica, sans-serif", color: AAS_NAVY, minHeight: 1120 }}
    >
      <div className="flex items-start justify-between px-10 py-8" style={{ background: AAS_NAVY }}>
        <div>
          <p className="text-[13px] font-bold leading-[1.5] tracking-[0.3em] text-white" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>ADVANCED ASSESSMENT</p>
          <p className="text-[13px] font-bold leading-[1.5] tracking-[0.3em] text-white" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>
            <span style={{ color: AAS_GOLD }}>&amp;</span> SOLUTIONS
          </p>
        </div>
        <p className="text-[30px] font-bold leading-none text-white" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>TIMESHEET</p>
      </div>

      <div className="grid grid-cols-2 gap-8 px-10 py-7" style={{ background: AAS_SOFT }}>
        <div>
          <p className="text-[10px] font-bold tracking-[0.22em]" style={{ color: AAS_SLATE }}>COMPLETED BY</p>
          <p className="mt-2 text-[15px] font-bold">{by || "Jermaine Smith"}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold tracking-[0.22em]" style={{ color: AAS_SLATE }}>TIMESHEET PERIOD</p>
          <p className="mt-2 text-[15px] font-bold">{dmyKey(from)} to {dmyKey(to)}</p>
        </div>
      </div>

      <div className="px-10 pt-7">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr style={{ background: AAS_NAVY, color: "#fff" }}>
              <th className="px-3 py-3 text-left text-[10px] font-bold tracking-[0.16em]">DATE</th>
              <th className="px-3 py-3 text-left text-[10px] font-bold tracking-[0.16em]">CASE</th>
              <th className="px-3 py-3 text-left text-[10px] font-bold tracking-[0.16em]">TASK / ACTIVITY</th>
              <th className="w-24 px-3 py-3 text-right text-[10px] font-bold tracking-[0.16em]">TOTAL TIME</th>
              <th className="px-3 py-3 text-left text-[10px] font-bold tracking-[0.16em]">NOTES</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, k) => (
              <tr key={k} style={{ borderBottom: `1px solid ${AAS_LINE}` }}>
                <td className="whitespace-nowrap px-3 py-2.5">{dmyKey(r.date)}</td>
                <td className="px-3 py-2.5">{r.caseTitle || "—"}</td>
                <td className="px-3 py-2.5">{r.task || "—"}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">{hmm(r.minutes)}</td>
                <td className="px-3 py-2.5" style={{ color: AAS_SLATE }}>{r.notes || ""}</td>
              </tr>
            ))}
            {Array.from({ length: pad }).map((_x, k) => (
              <tr key={`p${k}`} style={{ borderBottom: `1px solid ${AAS_LINE}` }}>
                <td className="px-3 py-2.5">&nbsp;</td><td /><td /><td /><td />
              </tr>
            ))}
            <tr style={{ background: AAS_SOFT }}>
              <td colSpan={3} className="px-3 py-3 font-bold">Total Time for Period</td>
              <td className="px-3 py-3 text-right font-bold">{hmm(total)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      <div className="mt-10 flex items-center justify-between px-10 py-5 text-[12px]" style={{ background: AAS_NAVY, color: "#fff" }}>
        <span><span style={{ color: AAS_GOLD }}>E</span> {AAS_EMAIL}</span>
        <span><span style={{ color: AAS_GOLD }}>W</span> {AAS_WEB}</span>
      </div>
    </div>
  );
}
