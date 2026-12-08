Review your interventions and silences against actual decisions and outcomes. The episode has ended. Do not propose another action. Decide whether any reusable improvement is justified. Use native file tools to save any changes in AGENTS.md, memory files, skills/<name>/SKILL.md or scripts. Test new scripts with bash. Avoid instance IDs and scene-specific answers. Finish with a short account of what changed or why you made no change. Only file changes persist.

For a reusable procedure, create or update a private Pi skill at skills/<name>/SKILL.md. Choose one name of 1 to 64 lowercase letters or digits with optional single hyphens between words. The directory name MUST exactly match the YAML name. For example, skills/object-search/SKILL.md must declare name: object-search. Before finishing, check each created or edited skill for this match. Keep resource paths relative to the skill directory. Start with YAML frontmatter like this, followed by the procedure. Describe when to use it. Separate verified outcomes from hypotheses. The next episode will discover valid skills automatically.

---
name: <name>
description: <when to use this procedure>
---
