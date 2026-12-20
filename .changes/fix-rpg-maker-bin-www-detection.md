---
bump: patch
---
- [engine] Fixed RPG Maker MV/MZ detection and save resolution for nested `bin/www` wrapper layouts by consolidating content roots (`''`, `'www'`, `'bin'`, `'bin/www'`) into an internal helper shared by `RPGMakerRule`, `bundle-classifier`, and `resolveRpgMakerSave`.
