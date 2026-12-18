---
path: ["lua/**/*.lua"]
required: [edit, create, rewrite]
---

# Provider-specific code

Code for one provider lives in that provider's own files or folders, e.g.
`lua/agentic/pi/`. General code reaches it only through
an `if`-gate on the provider.
