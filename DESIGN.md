# Postern · implementation direction

Reference: `design/PosternApp.dc.html`, `AuthSteps.dc.html`, `ToolPanel.dc.html`, and the bundled Classical design system. The subject is a personal SSH workspace for developers, with a book-like collection of hosts, identities, and commands.

Palette: paper `#f3f2f2`, surface `#eae9e9`, ink `#201f1d`, muted ink `#7d7979`, brass `#b68235`, dark brass `#7d5411`. Status colors are functional, not decoration. All application styles consume CSS tokens.

Typography: Cormorant Garamond for the brand, host names, and session indices; Lora for English body; system Chinese text for page headings and compact controls; IBM Plex Mono for addresses and the terminal. Fonts ship locally with the application.

Layout: a quiet title bar with numbered session tabs, a labeled navigation rail, a grouped host index, and a generous main reading pane. The host index stays available while switching terminal sessions, and two sessions can share the reading pane side by side without leaving the tab bar. The collection page uses a ruled host table. Host details appear only when a host is selected, including the jump host and startup command when set. Backup has direct local export and restore actions plus an explicit, manual WebDAV section.

```
Postern | Hosts | 01 <host name> | +                         window
rail    | Hosts     | Collection / real SSH terminal
        | Search    | Heading, quiet actions
        | Groups    | Ruled host table / terminal content
        |           | Context and identity details
Backup  | Add host  | Connection status
```

Signature: the numbered book-tab sessions and the fine brass rules from the supplied design. Identity details use a compact split layout; empty pages keep one clear primary action. Start with an empty collection and clear actions to add a host or identity. Every terminal session uses SSH2; there are no simulated connections or preloaded commands. Cloud backup uses user-initiated encrypted WebDAV upload and restore. Signing into a self-hosted sync server enables automatic workspace sync. Its web console manages devices, revision history and accounts. Application updates are checked only on request, verified against a pinned Ed25519 release key, and never installed silently.

Critique: the original design already intentionally chooses an editorial palette. Keep it instead of adding gradients, colorful dashboard tiles, or a dark terminal by default. Chinese text needs more space than the English mockup; use compact functional headings with readable utility text. A dark terminal remains an opt-in setting.

Interface copy: show names, values, connection status, and action outcomes. Avoid duplicate bilingual headings, protocol and encryption implementation labels, decorative numbering, and repeated add buttons. Keep passphrase requirements, destructive-action consequences, session-log sensitivity, and command-execution notices at the relevant step. Technical implementation details belong in documentation.
