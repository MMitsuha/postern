# Postern · implementation direction

Reference: `design/PosternApp.dc.html`, `AuthSteps.dc.html`, `ToolPanel.dc.html`, and the bundled Classical design system. The subject is a personal SSH workspace for developers, with a book-like collection of hosts, identities, and commands.

Palette: paper `#f3f2f2`, surface `#eae9e9`, ink `#201f1d`, muted ink `#7d7979`, brass `#b68235`, dark brass `#7d5411`. Status colors are functional, not decoration. All application styles consume CSS tokens.

Typography: Cormorant Garamond for the brand, English headings, and session indices; Lora for English body; a local Chinese serif fallback for Chinese headings; system Chinese text for compact controls; IBM Plex Mono for addresses and the terminal. Fonts ship locally with the application.

Layout: a quiet title bar with numbered session tabs, a narrow tool rail, a grouped host index, and a generous main reading pane. The host index stays available while switching terminal sessions. The collection landing page uses a ruled host table and a small backup note, not a grid of unrelated cards.

```
Postern | Workspace | 01 <host name> | +              Backup | window
rail    | Hosts     | Collection / real SSH terminal
        | Search    | Heading, quiet actions
        | Groups    | Ruled host table / terminal content
        |           | Context and identity details
        | Backup    | Connection status
```

Signature: the numbered book-tab sessions and the fine brass rules from the supplied design. Onboarding and identity pages reuse its editorial split layout. Start with an empty collection and clear actions to add a host or identity. Every terminal session uses SSH2; there are no simulated connections or preloaded commands. Cloud backup remains reserved for a future release.

Critique: the original design already intentionally chooses an editorial palette. Keep it instead of adding gradients, colorful dashboard tiles, or a dark terminal by default. Chinese text needs more space than the English mockup; use restrained serif headings with readable utility text. A dark terminal remains an opt-in setting.
