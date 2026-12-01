import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { normalizeFrost, OvelleProvider } from '@ovelle/ui'

type Appearance = { glassFrost: number; reduceTransparency: boolean; reduceMotion: boolean }
const defaults: Appearance = { glassFrost: 35, reduceTransparency: false, reduceMotion: false }
const storageKey = 'ovelle:desktop-appearance'
const AppearanceContext = createContext<(next: Partial<Appearance>) => void>(() => {})

function readAppearance(): Appearance {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    return {
      glassFrost: normalizeFrost(value?.glassFrost),
      reduceTransparency: value?.reduceTransparency === true,
      reduceMotion: value?.reduceMotion === true,
    }
  } catch { return defaults }
}

export function DesktopAppearance({ children }: { children: ReactNode }) {
  const [appearance, setAppearance] = useState(readAppearance)
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(appearance)) } catch { /* Keep the current window usable. */ }
  }, [appearance])
  return <AppearanceContext.Provider value={next => setAppearance(previous => ({ ...previous, ...next }))}>
    <OvelleProvider {...appearance}>{children}</OvelleProvider>
  </AppearanceContext.Provider>
}

export function useUpdateDesktopAppearance() { return useContext(AppearanceContext) }
