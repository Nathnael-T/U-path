import test from 'node:test'
import assert from 'node:assert/strict'
import { supportedLanguages } from './translations.js'
import { consultationMonitoringTranslations } from './consultationMonitoringTranslations.js'
import { consultantPortalTranslations } from './consultantPortalTranslations.js'

test('consultation monitoring and consultant profile labels exist in every supported language', () => {
  const keys = [
    ...Object.keys(consultationMonitoringTranslations.en),
    'consultant.portal.dashboardNav',
    'consultant.portal.profileNav',
    'consultant.portal.profileTitle',
    'consultant.portal.profileIntro',
    'consultant.portal.accountInfo',
    'consultant.portal.profileName',
    'consultant.portal.profileEmail',
    'consultant.portal.passwordTitle',
    'consultant.portal.newPassword',
    'consultant.portal.confirmPassword',
    'consultant.portal.passwordSave',
    'consultant.portal.profileSaving',
    'consultant.portal.passwordUpdated',
    'consultant.portal.passwordShort',
    'consultant.portal.passwordMismatch',
    'consultant.portal.updateError',
  ]
  for (const language of supportedLanguages) {
    assert.deepEqual(
      keys.filter((key) => typeof (consultationMonitoringTranslations[language]?.[key] ?? consultantPortalTranslations[language]?.[key]) !== 'string'),
      [],
      `${language} is missing consultation monitoring or profile translations`,
    )
  }
})
