/** Drawings for the home page. All are decoration: the words beside them say the same thing. */

const paper = 'fill-white stroke-slate-300 dark:stroke-slate-500'
const ink = 'fill-slate-800'
const faint = 'fill-slate-300'

/** The site's mark, as in favicon.svg. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <rect x="2" y="5" width="28" height="22" rx="3" className="fill-blue-700" />
      <rect x="6" y="10" width="14" height="2.5" rx="1" className="fill-white" />
      <rect x="6" y="15" width="20" height="2" rx="1" className="fill-blue-200" />
      <rect x="6" y="19.5" width="16" height="2" rx="1" className="fill-blue-200" />
    </svg>
  )
}

const BARS = [3, 1, 1, 2, 1, 3, 1, 1, 2, 2, 1, 1, 3, 1, 2, 1, 1, 2, 3, 1, 1, 1, 2, 1, 3, 2, 1, 1, 2, 1, 1, 3, 1, 2, 3]

/** Bars and gaps by turns, stretched to the width asked for. */
function Barcode({ x, y, width, height }: { x: number, y: number, width: number, height: number }) {
  const unit = width / BARS.reduce((sum, bar) => sum + bar, 0)
  let left = x
  return BARS.map((bar, index) => {
    const at = left
    left += bar * unit
    return index % 2 === 0 && <rect key={index} x={at} y={y} width={bar * unit} height={height} className={ink} />
  })
}

const QR = ['1111111010', '1000001001', '1011101110', '1011101010', '1011101001', '1000001110', '1111111011', '0000000101', '1101101110', '0110010011']

function QrCode({ x, y, size }: { x: number, y: number, size: number }) {
  const cell = size / QR.length
  return QR.flatMap((row, r) => [...row].map((on, c) => on === '1' && <rect key={`${r}-${c}`} x={x + c * cell} y={y + r * cell} width={cell + 0.1} height={cell + 0.1} className={ink} />))
}

function Lines({ x, y, widths, gap, height, className = faint }: { x: number, y: number, widths: number[], gap: number, height: number, className?: string }) {
  return widths.map((width, index) => <rect key={index} x={x} y={y + index * gap} width={width} height={height} rx={height / 2} className={className} />)
}

/** A sheet of labels behind a thermal printer, which prints one label as the page opens. */
export function PrinterArt({ className }: { className?: string }) {
  const cells = Array.from({ length: 18 }, (_, i) => ({ x: 24 + (i % 3) * 62, y: 26 + Math.floor(i / 3) * 40 }))

  return (
    <svg viewBox="0 0 480 400" aria-hidden className={className}>
      <defs>
        <clipPath id="printer-mouth"><rect x="190" y="205" width="250" height="195" /></clipPath>
      </defs>
      <circle cx="270" cy="190" r="180" className="fill-blue-100 dark:fill-blue-950" />
      <g transform="translate(28 40) rotate(-7)">
        <rect width="220" height="286" rx="6" strokeWidth="1.5" className={paper} />
        {cells.map(({ x, y }, index) => (
          <g key={index}>
            <rect x={x - 6} y={y - 6} width="56" height="33" rx="4" strokeWidth="1" className={index < 8 ? 'fill-blue-50 stroke-blue-300' : 'fill-white stroke-slate-200'} />
            {index < 8 && <Lines x={x} y={y} widths={[30, 40, 34]} gap={7.5} height={3} className="fill-blue-700/70" />}
          </g>
        ))}
      </g>
      <g>
        <path d="M206 98 q4 -34 40 -34 h138 q36 0 40 34 z" className="fill-slate-600 dark:fill-slate-500" />
        <rect x="278" y="76" width="74" height="12" rx="6" className="fill-slate-400/60" />
        <rect x="184" y="94" width="262" height="122" rx="16" className="fill-slate-800 dark:fill-slate-700" />
        <circle cx="414" cy="126" r="9" className="fill-slate-600 dark:fill-slate-500" />
        <circle cx="414" cy="126" r="4" className="printer-light fill-emerald-400" />
        <rect x="212" y="118" width="64" height="8" rx="4" className="fill-slate-600 dark:fill-slate-500" />
        <rect x="206" y="196" width="218" height="13" rx="6.5" className="fill-slate-950" />
      </g>
      <g clipPath="url(#printer-mouth)">
        <g className="printer-label">
          <rect x="222" y="190" width="186" height="192" rx="8" strokeWidth="1.5" className={paper} />
          <text x="238" y="250" fontSize="32" fontWeight="700" className={ink}>BOX 07</text>
          <rect x="238" y="262" width="154" height="3" className={ink} />
          <Lines x={238} y={277} widths={[72, 58, 66]} gap={13} height={6} className="fill-slate-400" />
          <QrCode x={344} y={276} size={48} />
          <Barcode x={238} y={336} width={154} height={30} />
        </g>
      </g>
    </svg>
  )
}

/** Rows of a list, each landing on a label. */
export function ListArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 140" aria-hidden className={className}>
      <rect x="24" y="24" width="124" height="92" rx="6" className={paper} />
      <path d="M24 30 a6 6 0 0 1 6 -6 h112 a6 6 0 0 1 6 6 v10 h-124 z" className="fill-slate-200" />
      {[0, 1, 2].map((row) => (
        <g key={row}>
          <rect x="25" y={44 + row * 24} width="122" height="22" className={row === 1 ? 'fill-blue-100' : 'fill-white'} />
          <Lines x={34} y={52 + row * 24} widths={[24]} gap={0} height={6} className={row === 1 ? 'fill-blue-700' : faint} />
          <Lines x={68} y={52 + row * 24} widths={[30]} gap={0} height={6} className={row === 1 ? 'fill-blue-700' : faint} />
          <Lines x={108} y={52 + row * 24} widths={[28]} gap={0} height={6} className={row === 1 ? 'fill-blue-700' : faint} />
        </g>
      ))}
      <Arrow />
      {[0, 1, 2, 3].map((index) => {
        const [x, y] = [196 + (index % 2) * 56, 24 + Math.floor(index / 2) * 48]
        const on = index === 1
        return (
          <g key={index}>
            <rect x={x} y={y} width="48" height="40" rx="5" strokeWidth={on ? 2 : 1} className={on ? 'fill-white stroke-blue-700 dark:stroke-blue-400' : paper} />
            <Lines x={x + 8} y={y + 10} widths={[20, 30, 26]} gap={8} height={4} className={on ? 'fill-blue-700' : faint} />
          </g>
        )
      })}
    </svg>
  )
}

function Arrow() {
  return <path d="M160 70 h20 m-7 -7 l7 7 l-7 7" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="stroke-slate-400 dark:stroke-slate-500" />
}

/** A label in the editor, with the QR code selected. */
export function DesignArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 140" aria-hidden className={className}>
      <rect x="64" y="18" width="192" height="104" rx="6" className={paper} />
      <Lines x={78} y={34} widths={[76]} gap={0} height={12} className={ink} />
      <Lines x={78} y={56} widths={[60, 68]} gap={12} height={5} />
      <Barcode x={78} y={86} width={84} height={22} />
      <QrCode x={182} y={42} size={54} />
      <rect x="176" y="36" width="66" height="66" fill="none" strokeWidth="1.5" className="stroke-blue-600" />
      {[[176, 36], [242, 36], [176, 102], [242, 102]].map(([x, y]) => <rect key={`${x}-${y}`} x={x! - 4} y={y! - 4} width="8" height="8" rx="1.5" strokeWidth="1.5" className="fill-white stroke-blue-600" />)}
      <path d="M242 102 l5 21 l5 -7 l8 -1 z" strokeWidth="1.5" strokeLinejoin="round" className="fill-slate-900 stroke-white" />
    </svg>
  )
}

/** ZPL source, and the label it prints. */
export function ZplArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 140" aria-hidden className={className}>
      <rect x="24" y="18" width="124" height="104" rx="6" className="fill-slate-800" />
      <g fontSize="11" className="font-mono">
        {[['^XA', 'fill-slate-400'], ['^FO40,40', 'fill-sky-300'], ['^A0N,60,60', 'fill-sky-300'], ['^FDBOX 07^FS', 'fill-amber-300'], ['^XZ', 'fill-slate-400']].map(([text, color], index) => (
          <text key={text} x="36" y={39 + index * 17} className={color}>{text}</text>
        ))}
      </g>
      <Arrow />
      <rect x="196" y="24" width="104" height="92" rx="6" className={paper} />
      <text x="208" y="56" fontSize="22" fontWeight="700" className={ink}>BOX 07</text>
      <rect x="208" y="65" width="80" height="2" className={ink} />
      <Barcode x={208} y={77} width={80} height={26} />
    </svg>
  )
}

/** A cardboard box, drawn to sit behind a label. */
export function BoxArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 600 440" aria-hidden className={className}>
      <ellipse cx="300" cy="424" rx="270" ry="14" className="fill-slate-300/70 dark:fill-black/40" />
      <rect x="34" y="78" width="532" height="346" rx="4" className="fill-[#c99a66] dark:fill-[#a87c4d]" />
      <rect x="34" y="78" width="532" height="16" className="fill-black/15" />
      <rect x="18" y="16" width="564" height="66" rx="5" className="fill-[#d9ae7c] dark:fill-[#b98b5a]" />
      <rect x="18" y="72" width="564" height="10" className="fill-black/10" />
      <rect x="248" y="38" width="104" height="24" rx="12" className="fill-[#6f4b28] dark:fill-[#4b3119]" />
    </svg>
  )
}

/** Outlines of die-cut labels, fading out before they reach the heading: a backdrop. */
export function LabelGrid({ className }: { className?: string }) {
  return (
    <svg aria-hidden className={className}>
      <defs>
        <pattern id="label-grid" width="132" height="60" patternUnits="userSpaceOnUse">
          <rect x="4.5" y="4.5" width="122" height="50" rx="7" fill="none" className="stroke-slate-300 dark:stroke-slate-800" />
        </pattern>
        <radialGradient id="label-grid-fade" cx="0.9" cy="0.05" r="0.45">
          <stop offset="0.3" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="label-grid-mask"><rect width="100%" height="100%" fill="url(#label-grid-fade)" /></mask>
      </defs>
      <rect width="100%" height="100%" fill="url(#label-grid)" mask="url(#label-grid-mask)" />
    </svg>
  )
}
