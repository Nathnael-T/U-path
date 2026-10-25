import test from 'node:test'
import assert from 'node:assert/strict'
import { supportedLanguages } from './translations.js'
import { consultantApplicationTranslations } from './consultantApplicationTranslations.js'

test('consultant application and specialization labels exist in every supported language', () => {
  const keys = Object.keys(consultantApplicationTranslations.en)
  for (const language of supportedLanguages) {
    assert.deepEqual(
      keys.filter((key) => typeof consultantApplicationTranslations[language]?.[key] !== 'string'),
      [],
      `${language} is missing consultant application translations`,
    )
  }
})
