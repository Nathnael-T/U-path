import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { isSupportedLanguage, translate } from '../i18n/translations'

const LANGUAGE_STORAGE_KEY = 'collegeprep-language'
const LanguageContext = createContext(null)

function getSavedLanguage() {
  try {
    const savedLanguage = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    return isSupportedLanguage(savedLanguage) ? savedLanguage : 'en'
  } catch {
    return 'en'
  }
}

function LanguageProvider({ children }) {
  const [language, setLanguage] = useState(getSavedLanguage)

  useEffect(() => {
    const direction = language === 'ar' ? 'rtl' : 'ltr'
    document.documentElement.lang = language
    document.documentElement.dir = direction
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
    } catch {
      // The selected language still works for this session when storage is unavailable.
    }
  }, [language])

  const value = useMemo(() => ({ language, setLanguage, t: (key, values) => translate(language, key, values) }), [language])

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}

function useLanguage() {
  const context = useContext(LanguageContext)
  if (!context) throw new Error('useLanguage must be used within LanguageProvider')
  return context
}

export { LanguageProvider, useLanguage }
