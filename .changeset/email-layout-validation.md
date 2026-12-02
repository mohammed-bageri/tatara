---
"@tatara/email": patch
---

fix(email): validate primaryColor and language to prevent HTML/CSS injection

primaryColor and language parameters are now validated before interpolation into HTML attributes and CSS. Invalid colors default to #000000, invalid language tags default to "en".
