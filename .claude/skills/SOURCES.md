# Installed design skills — provenance

Installed 2026-10-10 into this project only (`.claude/skills/`). Each source was checked on
GitHub (organization owner, licence, recent activity, not a fork). Every file was reviewed
before copying: the skills are Markdown, and the only scripts (UI/UX Pro Max) use the Python
standard library, read local CSV data, and make no network calls.

| Skill | Source repository | Commit | Licence |
| --- | --- | --- | --- |
| frontend-design | github.com/anthropics/skills (`skills/frontend-design`) — official Anthropic | dbd4588f9e1033efb41dad4bef2f7947c8993d44 | Apache-2.0 (LICENSE.txt) |
| refactoring-ui | github.com/wondelai/skills (`refactoring-ui`) | c172996495bed0fcd26896a9416b2093fd7073f0 | MIT |
| ux-heuristics | github.com/wondelai/skills (`ux-heuristics`) | c172996495bed0fcd26896a9416b2093fd7073f0 | MIT |
| hooked-ux | github.com/wondelai/skills (`hooked-ux`) | c172996495bed0fcd26896a9416b2093fd7073f0 | MIT |
| ios-hig-design | github.com/wondelai/skills (`ios-hig-design`) | c172996495bed0fcd26896a9416b2093fd7073f0 | MIT |
| design-sprint | github.com/wondelai/skills (`design-sprint`) | c172996495bed0fcd26896a9416b2093fd7073f0 | MIT |
| ui-ux-pro-max | github.com/nextlevelbuilder/ui-ux-pro-max-skill (`.claude/skills/ui-ux-pro-max`) | 50d8a7de0900119855614541f15a1a616691eb33 | MIT |

Local changes: `ui-ux-pro-max/SKILL.md` script paths point at the project-relative
`.claude/skills/ui-ux-pro-max/scripts/search.py` (upstream assumes a plugin root); its
`scripts/tests` folder was not copied.

Note: none of these are "verified" by a central registry. Only `frontend-design` is published
by Anthropic; the others are community skills, reviewed manually as above. To update, re-clone
the repository, diff against the pinned commit, and review before replacing.
