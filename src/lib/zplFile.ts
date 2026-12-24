import { type MonochromeRaster, type ZplCommandNode, type ZplLabelNode, createRenderSession, getCommandCapability, parseDocument } from 'zplr/web'

import { MAX_LABEL_HEIGHT, MAX_LABEL_WIDTH, MIN_LABEL_INCHES } from './design'
import type { Density } from './density'
import { SHEETS } from './sheets'

/**
 * Reads ZPL files made elsewhere. This imports the renderer, so load it with `import()`.
 * A file is a sequence of formats (`^XA`…`^XZ`) and loose commands. Later ones use what earlier ones
 * set or stored in the printer, so labels are always drawn in order in one session.
 */

export const MAX_FILE_LABELS = 200

/** Changes to the printer that outlast the label, by what they do. */
export type SettingsGroup = 'speed' | 'media' | 'files' | 'network' | 'settings'

const SPEED = new Set(['^MD', '~SD', '^PR'])
const MEDIA = new Set(['^MM', '^MN', '^MT', '^MF', '^ML', '^MW', '~TA', '^JS', '~JS', '~JC', '~JG', '~JL', '^JJ', '^JT', '^JZ', '^SS', '~PL'])
const FILES = new Set(['~EG', '^JB', '~JB'])
/** Settings the renderer files under text or format. */
const OTHER_SETTINGS = new Set(['^ST', '^SL', '^KL', '^SZ', '^SO'])
/** Questions to the printer, and actions that end with the job: pausing, cutting, feeding a label. */
const PASSING = new Set([
  '~HB', '~HD', '^HF', '^HG', '^HH', '~HI', '~HM', '~HQ', '~HS', '^HT', '~HU', '^HV', '^HW', '^HY', '^HZ', '^LF', '^WD', '~WC', '~WQ',
  '~DN', '^SP', '^CN', '^CP', '^PF', '^PH', '~PH', '^PN', '^PP', '~PP', '~PS', '^XB',
])
const PRINTS = new Set(['^FD', '^FV', '^SN', '^GB', '^GC', '^GD', '^GE', '^GF', '^GS', '^XG', '^IM', '^IL', '^XF'])

function settingsGroup(command: ZplCommandNode): SettingsGroup | null {
  const { canonical } = command
  if (SPEED.has(canonical)) return 'speed'
  if (MEDIA.has(canonical)) return 'media'
  // Clearing a picture out of temporary memory (R:, the default) is tidying up after the label.
  if (FILES.has(canonical) || (canonical === '^ID' && /^\s*[^R]:/i.test(command.rawParameters))) return 'files'
  if (OTHER_SETTINGS.has(canonical)) return 'settings'
  const known = getCommandCapability(canonical)
  if (known?.category === 'network') return 'network'

  return known?.effect === 'device' && known.category === 'printer' && !PASSING.has(canonical) ? 'settings' : null
}

function prints(label: ZplLabelNode): boolean {
  // `^DF` stores the format in the printer for later instead of printing it.
  return label.commands.some((command) => PRINTS.has(command.canonical)) && !label.commands.some((command) => command.canonical === '^DF')
}

interface Edit {
  start: number
  end: number
  text: string
}

function applyEdits(source: string, edits: Edit[]): string {
  let result = ''
  let at = 0
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    if (edit.start >= at) {
      result += source.slice(at, edit.start) + edit.text
      at = edit.end
    }
  }

  return result + source.slice(at)
}

export interface ZplFile {
  source: string
  labels: ZplLabelNode[]
  /** Commands that change the printer's settings, by kind, each named once. */
  changes: Map<SettingsGroup, string[]>
  /** The file has the printer read other characters than `^`, `~` and `,` as commands from then on. */
  changesSyntax: boolean
  /** The last label has no `^XZ`, so the printer keeps waiting for the rest of it. */
  unfinished: boolean
  rfid: boolean
}

/** Null when there is no label in it. */
export function readZplFile(source: string): ZplFile | null {
  const { items, labels, syntax } = parseDocument(source)
  const printing = labels.filter((label) => label.explicit && prints(label))
  if (printing.length === 0) {
    return null
  }
  const changes: ZplFile['changes'] = new Map()
  const commands = items.flatMap((item) => item.kind === 'label' ? item.commands : [item])
  for (const command of commands) {
    const group = settingsGroup(command)
    if (group) {
      changes.set(group, [...new Set([...changes.get(group) ?? [], command.canonical])])
    }
  }

  return {
    source,
    labels: printing,
    changes,
    changesSyntax: syntax.formatPrefix !== '^' || syntax.controlPrefix !== '~' || syntax.delimiter !== ',',
    unfinished: labels.at(-1)!.commands.at(-1)?.canonical !== '^XZ',
    rfid: commands.some((command) => getCommandCapability(command.canonical)?.category === 'rfid'),
  }
}

/** The file as it is sent to the printer. With one copy and nothing left out it is unchanged. */
export function printableZpl(file: ZplFile, { copies, leaveOut }: { copies: number, leaveOut: boolean }): string {
  const edits: Edit[] = []
  const remove = ({ span }: { span: { start: number, end: number } }) => edits.push({ ...span, text: '' })
  if (leaveOut) {
    for (const item of parseDocument(file.source).items) {
      if (item.kind === 'command') {
        if (settingsGroup(item)) remove(item)
        continue
      }
      const settings = item.commands.filter((command) => settingsGroup(command) !== null)
      if (settings.length > 0 && item.commands.every((command) => settings.includes(command) || ['^XA', '^XZ', '^FS'].includes(command.canonical))) {
        // Nothing else in it, and an empty format could feed a blank label.
        remove(item)
      } else {
        settings.forEach(remove)
      }
    }
  }
  if (copies > 1) {
    for (const label of file.labels) {
      const quantity = label.commands.findLast((command) => command.canonical === '^PQ')
      const end = label.commands.findLast((command) => command.canonical === '^XZ')
      if (quantity) {
        const [first, ...rest] = quantity.parameters
        const each = Math.max(1, Number.parseInt(first ?? '', 10) || 1)
        edits.push({ ...quantity.span, text: `${quantity.prefix}PQ${[each * copies, ...rest].join(quantity.delimiter)}` })
      } else if (end) {
        edits.push({ start: end.span.start, end: end.span.start, text: `${end.prefix}PQ${copies}` })
      }
    }
  }

  return applyEdits(file.source, edits)
}

/** Dots given by the last `^PW` and `^LL` that apply to the first label. */
function dotsOf(file: ZplFile): { width: number | null, height: number | null } {
  const until = file.labels[0]!.span.end
  let width: number | null = null
  let height: number | null = null
  for (const command of parseDocument(file.source.slice(0, until)).items.flatMap((item) => item.kind === 'label' ? item.commands : [])) {
    const dots = Number.parseInt(command.parameters[0] ?? '', 10)
    if (command.canonical === '^PW' && dots > 0) width = dots
    if (command.canonical === '^LL' && dots > 0) height = dots
  }

  return { width, height }
}

/**
 * The resolution a file was probably made for. It is not written in the file; a label wider than the
 * common 4" printers take at one resolution was more likely made for the next.
 */
export function guessDensity(file: ZplFile): Density {
  const { width } = dotsOf(file)
  if (width === null || width <= 880) return 8

  return width <= 1320 ? 12 : 24
}

/** Label size in inches, or null when the file does not give a usable one. */
export function sizeOf(file: ZplFile, density: Density): { width: number, height: number } | null {
  const dots = dotsOf(file)
  if (dots.width === null || dots.height === null) {
    return null
  }
  const width = dots.width / density / 25.4
  const height = dots.height / density / 25.4
  // Files round to dots and often name the print head's width, a little over the label's.
  const near = Object.values(SHEETS).find((spec) => spec.thermal && Math.abs(spec.labelWidth - width) < 0.11 && Math.abs(spec.labelHeight - height) < 0.06)
  if (near) {
    return { width: near.labelWidth, height: near.labelHeight }
  }
  const size = { width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100 }

  return size.width >= MIN_LABEL_INCHES && size.width <= MAX_LABEL_WIDTH && size.height >= MIN_LABEL_INCHES && size.height <= MAX_LABEL_HEIGHT ? size : null
}

export interface LabelPage {
  raster: MonochromeRaster
  /** Ways the picture may differ from the print, as sentences. */
  notes: string[]
}

/** Draws a file's labels in order, keeping each so going back is instant. */
export class ZplPages {
  readonly #session
  readonly #size
  readonly #pages: Promise<LabelPage>[] = []

  constructor(readonly file: ZplFile, density: Density, size: { width: number, height: number }) {
    this.#session = createRenderSession({ printDensity: density })
    this.#size = { width: Math.round(size.width * 25.4 * density), height: Math.round(size.height * 25.4 * density) }
  }

  page(index: number): Promise<LabelPage> {
    while (this.#pages.length <= index) {
      const next = this.#pages.length
      const before = this.#pages.at(-1) ?? Promise.resolve()
      this.#pages.push(before.catch(() => undefined).then(() => this.#draw(next)))
    }

    return this.#pages[index]!
  }

  async #draw(index: number): Promise<LabelPage> {
    const label = this.file.labels[index]!
    const start = index === 0 ? 0 : this.file.labels[index - 1]!.span.end
    // One picture per label, whatever its print quantity.
    const quantities = label.commands.filter((command) => command.canonical === '^PQ')
    const source = applyEdits(this.file.source.slice(start, label.span.end), quantities.map(({ span }) => ({ start: span.start - start, end: span.end - start, text: '' })))
    const result = await this.#session.render(source, this.#size)
    const drawn = result.labels.at(-1)
    if (!drawn) {
      throw new Error('There was nothing to draw.')
    }
    const problems = [...result.diagnostics, ...drawn.diagnostics].filter((problem) => problem.severity !== 'info')

    return { raster: drawn.raster, notes: [...new Set(problems.flatMap((problem) => note(problem) ?? []))].slice(0, 6) }
  }
}

function note({ code, message }: { code: string, message: string }): string | null {
  const resource = /\b[A-Z]:[^\s]+/.exec(message)?.[0]
  switch (code) {
    case 'MISSING_GRAPHIC_RESOURCE':
      return `The picture ${resource ?? 'it uses'} is stored in the printer, so it cannot be shown here.`
    case 'MISSING_STORED_FORMAT':
      return `The layout ${resource ?? 'it uses'} is stored in the printer, so it cannot be shown here.`
    case 'FONT_SUBSTITUTED':
      return `The font ${resource ?? 'it uses'} is stored in the printer, so another is shown here.`
    // Leftovers between commands, which printers skip too; usual at the start of label software's files.
    case 'TEXT_OUTSIDE_COMMAND':
    case 'INVALID_COMMAND':
    case 'UNTERMINATED_FIELD':
    // Reported for the whole file.
    case 'UNTERMINATED_FORMAT':
      return null
    default:
      return message
  }
}
