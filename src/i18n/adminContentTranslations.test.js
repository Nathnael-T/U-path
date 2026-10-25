import test from 'node:test'
import assert from 'node:assert/strict'
import { supportedLanguages } from './translations.js'
import { adminContentTranslations } from './adminContentTranslations.js'

test('content management status and action labels exist in every supported language', () => {
  const requiredKeys = [
    'cms.addQuestion',
    'cms.loading',
    'cms.saving',
    'cms.retry',
    'cms.loadError',
    'cms.emptyEssay',
    'cms.emptyQuestions',
    'cms.saveError',
    'cms.saveSuccess',
  ]

  for (const language of supportedLanguages) {
    for (const key of requiredKeys) {
      assert.equal(typeof adminContentTranslations[language]?.[key], 'string', `${language} is missing ${key}`)
      assert.notEqual(adminContentTranslations[language][key].trim(), '', `${language} has an empty ${key}`)
    }
  }
})
