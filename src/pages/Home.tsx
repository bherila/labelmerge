import { ArrowRight, FileUp, PencilRuler, Printer, Rows3 } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'

import boxLabel from '../assets/box-label.png'
import { Preview } from '../components/Preview'
import { button, card, field, primaryButton } from '../components/ui'
import { DEFAULT_SETTINGS, buildJob } from '../lib/layout'
import { parseLabels } from '../lib/parser'
import { QUICK_LINK_PREFIX, quickLinkHash } from '../lib/quickLink'

const SOURCE = 'https://github.com/bherila/labelmerge'
const AUTHOR = { site: 'https://bherila.net', github: 'https://github.com/bherila', linkedin: 'https://www.linkedin.com/in/bherila' }

const SAMPLE = [
  ['Jane Doe', '123 Main St', 'Springfield, IL 62701'],
  ['John Roe', '456 Oak Ave', 'Portland, OR 97201'],
  ['Zoë Müller', '78 Harbor Rd, Apt 4', 'Portland, ME 04101'],
  ['The Sample Family', '9 Cedar Ln', 'Austin, TX 78701'],
  ['Łucja Example', '2100 Lake Shore Dr', 'Madison, WI 53703'],
  ['Sam Placeholder', '31 Birch Ct', 'Boise, ID 83702'],
].map((cells) => cells.join('\t')).join('\n')

const FORMATS = [{ sheet: '5160', label: 'Avery sheet' }, { sheet: 'thermal-4x2', label: 'Thermal, 4" × 2"' }] as const

const USES = [
  { icon: Rows3, title: 'Address lists', text: 'Paste rows from a spreadsheet, import a CSV, or type them in. Text shrinks to fit, and half-used sheets start where you left off.', to: '/quick', action: 'Make address labels' },
  { icon: PencilRuler, title: 'One-off labels', text: 'Place text, barcodes, QR codes and lines on a label of a standard or custom size. Good for storage boxes, shelves and shipping.', to: '/labels/new', action: 'Design a label' },
  { icon: FileUp, title: 'ZPL files you already have', text: 'Open a label made for a Zebra printer to see what it prints, then print it as ZPL or PDF. It warns you before a file changes your printer’s settings.', to: '/labels/upload', action: 'Open a ZPL file' },
]

const ENGINEERING = [
  { title: 'Private by default', text: 'Reading a list, laying it out and making the PDF all happen in the browser. A link that carries addresses keeps them after the #, the part of a URL that browsers never send to a server.', file: 'src/lib/quickLink.ts' },
  { title: 'One layout, three outputs', text: 'The same code places every line on the screen, in the PDF and in the printer’s own language, ZPL. Thermal previews are drawn from the finished ZPL, so they show what the printer is sent.', file: 'src/lib/layout.ts' },
  { title: 'Shared edits that merge', text: 'A shared list saves small changes, not whole copies, and every address has its own revision. Two people can edit different addresses at once. An out-of-date edit is refused instead of overwriting newer work.', file: 'src/lib/entries.ts' },
  { title: 'Open to AI assistants', text: 'An assistant can import, edit and share lists over the Model Context Protocol. You choose what it may do, and it follows the same roles, limits and revision checks as the website.', file: 'worker/mcp.ts' },
  { title: 'Very little to run', text: 'The pages are static files. Only sign-in, saved work and assistants run server code: one Cloudflare Worker with a small database.', file: 'wrangler.jsonc' },
  { title: 'Checked before it ships', text: 'Server tests run against the real database migrations. Browser tests make real PDF and ZPL files under the site’s security policy. A change goes live only after they pass.', file: '.github/workflows/deploy.yml' },
]

const external = { target: '_blank', rel: 'noopener' }
const textLink = 'font-medium text-blue-700 underline underline-offset-2 hover:no-underline dark:text-blue-400'

export function Home() {
  const { hash, search } = useLocation()
  if (hash.startsWith(QUICK_LINK_PREFIX)) {
    // Quick labels lived here first, and links to it with addresses are still out there.
    return <Navigate to={{ pathname: '/quick', search, hash }} replace />
  }

  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-16 px-4 pt-10 pb-12 sm:gap-24 sm:px-6 sm:pt-16">
      <div className="flex flex-col gap-10">
        <div className="max-w-3xl">
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">Paste addresses. Print labels.</h1>
          <p className="mt-4 text-lg text-pretty text-slate-700 dark:text-slate-300">
            labelmerge turns a spreadsheet, a CSV or a few pasted lines into labels for Avery sheets and thermal printers.
            There is nothing to install, no account to make, and your addresses stay in your browser unless you save them.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Link to="/quick" className={primaryButton}>Make address labels</Link>
            <Link to="/labels/new" className={button}>Design a single label</Link>
          </div>
        </div>
        <Demo />
      </div>

      <section aria-labelledby="uses-heading">
        <h2 id="uses-heading" className="text-2xl font-semibold tracking-tight">Three ways to make a label</h2>
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {USES.map(({ icon: Icon, title, text, to, action }) => (
            <article key={to} className={`${card} flex flex-col p-5`}>
              <Icon className="size-6 text-blue-700 dark:text-blue-400" aria-hidden />
              <h3 className="mt-3 font-semibold">{title}</h3>
              <p className="mt-1 mb-4 text-sm text-slate-700 dark:text-slate-300">{text}</p>
              <Link to={to} className={`${textLink} mt-auto text-sm`}>{action}</Link>
            </article>
          ))}
        </div>
        <div className="mt-10 grid items-center gap-8 lg:grid-cols-2">
          <img src={boxLabel} width={1219} height={811} loading="lazy" alt="A storage box label: BOX 07, camping gear, a list of contents, a barcode and a QR code." className="w-full rounded-md bg-white shadow-md ring-1 ring-slate-300 dark:ring-slate-700" />
          <div>
            <h3 className="text-xl font-semibold">Know what is in the box</h3>
            <p className="mt-2 text-slate-700 dark:text-slate-300">
              A 4" × 6" label has room for a big number, the contents, and a code to scan. Sign in to keep your labels,
              then change one line and print the next box.
            </p>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">This picture is the app’s own preview of a ZPL label.</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="engineering-heading">
        <h2 id="engineering-heading" className="text-2xl font-semibold tracking-tight">How it is built</h2>
        <p className="mt-2 max-w-2xl text-slate-700 dark:text-slate-300">
          The <a href={SOURCE} {...external} className={textLink}>source is public</a>. Each part below links to the code behind it.
        </p>
        <dl className="mt-8 grid gap-x-10 gap-y-8 md:grid-cols-2 lg:grid-cols-3">
          {ENGINEERING.map(({ title, text, file }) => (
            <div key={file}>
              <dt className="font-semibold">{title}</dt>
              <dd className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                {text}
                <a href={`${SOURCE}/blob/main/${file}`} {...external} className={`${textLink} mt-2 block w-fit font-mono text-xs`}>{file}</a>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="author-heading" className="rounded-xl bg-slate-900 p-6 text-slate-100 sm:p-10 dark:bg-slate-900 dark:ring-1 dark:ring-slate-800">
        <h2 id="author-heading" className="text-2xl font-semibold tracking-tight">Made by Ben Herila</h2>
        <p className="mt-3 max-w-2xl text-slate-300">
          I’m an engineering leader and former startup founder and CTO, and I still like building useful things from start
          to finish. labelmerge is one of my personal projects. My site has the others, how I work with AI agents, and my resume.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm font-medium">
          <a href={AUTHOR.site} {...external} className="inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-2 text-slate-900 hover:bg-slate-200">
            See more of my work
            <ArrowRight className="size-4" aria-hidden />
          </a>
          <a href={AUTHOR.github} {...external} className="underline underline-offset-2 hover:no-underline">GitHub</a>
          <a href={AUTHOR.linkedin} {...external} className="underline underline-offset-2 hover:no-underline">LinkedIn</a>
        </div>
      </section>
    </main>
  )
}

/** The real parser, layout and preview, on made-up addresses that can be edited. */
function Demo() {
  const navigate = useNavigate()
  const [addresses, setAddresses] = useState(SAMPLE)
  const [sheet, setSheet] = useState<string>(FORMATS[0].sheet)
  const settings = useMemo(() => ({ ...DEFAULT_SETTINGS, sheet }), [sheet])
  const job = useMemo(() => buildJob(addresses, settings), [addresses, settings])
  const previewJob = useDeferredValue(job)

  function print() {
    void navigate(`/quick${quickLinkHash({ labels: parseLabels(addresses, settings.parserMode), settings: { sheet } })}`)
  }

  return (
    <section aria-label="Try it" className="grid gap-6 rounded-xl border border-slate-200 bg-white p-4 sm:p-6 lg:grid-cols-2 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex min-w-0 flex-col gap-4">
        <label className="text-sm font-semibold">
          Try it: edit these rows
          <textarea
            rows={8}
            maxLength={2000}
            wrap="off"
            spellCheck={false}
            autoComplete="off"
            value={addresses}
            onChange={(event) => setAddresses(event.target.value)}
            className={`${field} font-mono font-normal [tab-size:20]`}
          />
        </label>
        <fieldset className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <legend className="mb-1 font-semibold">Print on</legend>
          {FORMATS.map((format) => (
            <label key={format.sheet} className="inline-flex items-center gap-2">
              <input type="radio" name="demo-sheet" checked={sheet === format.sheet} onChange={() => setSheet(format.sheet)} />
              {format.label}
            </label>
          ))}
        </fieldset>
        <div>
          <button type="button" className={primaryButton} disabled={job.error !== null || job.labelCount === 0} onClick={print}>
            <Printer className="size-4" aria-hidden />
            Print {job.labelCount === 1 ? 'this label' : 'these labels'}
          </button>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">Opens them in Quick labels, where you can change the layout and get the file.</p>
        </div>
      </div>
      <div className="max-h-72 min-w-0 overflow-hidden rounded-lg bg-slate-200 px-4 pt-4 sm:max-h-96 sm:px-6 sm:pt-6 dark:bg-slate-800">
        <Preview job={previewJob} />
      </div>
    </section>
  )
}
