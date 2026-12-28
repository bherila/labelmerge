declare const __TOOLBOX_URL__: string

export function ToolboxLink() {
  if (typeof __TOOLBOX_URL__ !== 'string' || !__TOOLBOX_URL__) return null
  return (
    <a href={__TOOLBOX_URL__} target="_blank" rel="noopener noreferrer"
       className="inline-flex min-h-6 items-center gap-1 rounded text-xs font-semibold tracking-wide hover:underline focus-visible:outline-2" aria-label="Find tools and apps on vxcv (opens in a new tab)" title="Find tools and apps on vxcv (opens in a new tab)">
      vxcv<span aria-hidden="true">↗</span>
    </a>
  )
}
