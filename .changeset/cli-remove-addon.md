---
"@tatara/cli": minor
---

`tatara remove <addon…> [--dry-run]`: the inverse of `tatara add`. Deletes the files only the add-ons generated when the app never changed them, rewrites shared generated files without their contributions (or takes the lines out of files the app changed, when that is unambiguous), and drops their packages, scripts, install-script approvals, env variables, compose services and registries. Refuses while another selected add-on needs one of them, and lists the files the app changed for removal by hand.
