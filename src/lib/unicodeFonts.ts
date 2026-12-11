import boldUrl from '@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf?url'
import regularUrl from '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf?url'

import type { LoadUnicodeFonts } from './pdf'

async function bytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`the label font did not load (${response.status})`)
  }

  return new Uint8Array(await response.arrayBuffer())
}

let loading: ReturnType<LoadUnicodeFonts> | null = null

/** Noto Sans (SIL Open Font License 1.1), served from this site and fetched only when needed. */
export const loadNotoSans: LoadUnicodeFonts = () => {
  loading ??= Promise.all([bytes(regularUrl), bytes(boldUrl)]).then(([regular, bold]) => ({ regular, bold }))
  loading.catch(() => {
    loading = null
  })

  return loading
}
