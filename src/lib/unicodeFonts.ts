import boldUrl from '@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf?url'
import regularUrl from '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf?url'

import type { LoadUnicodeFont } from './pdf'

/** Each PDF runs in its own worker. The browser caches the versioned font assets. */
export const loadNotoSans: LoadUnicodeFont = async (weight) => {
  const response = await fetch(weight === 'bold' ? boldUrl : regularUrl)
  if (!response.ok) {
    throw new Error(`the label font did not load (${response.status})`)
  }

  return new Uint8Array(await response.arrayBuffer())
}
