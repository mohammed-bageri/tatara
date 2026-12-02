---
"@tatara/i18n": patch
---

fix(i18n): resolve language in t() and pick() functions

t() and pick() now call resolveLanguage() to handle region codes (ar-SA → ar) and normalize underscores (en_US → en) before lookup. This fixes issues where numeric count in Intl.PluralRules would throw for unsupported language tags.
