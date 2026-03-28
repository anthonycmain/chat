---
"@chat-adapter/whatsapp": minor
---

Add WhatsApp Flows support. `openModal()` now creates and publishes a WhatsApp Flow form from a `ModalElement`, sends it as an interactive flow message, and routes `nfm_reply` completions to `onModalSubmit` handlers — matching the same API surface as the Slack adapter.
