# Deployment Decision Flow

┌──────────┐
│  Start   │
└──────────┘

┌──────────┐
│  Tests   │
│  Pass?   │
└──────────┘



┌──┴──┐ ┌──┴──────┐
│ QA  │ │  Fix    │
│Check│ │  Bugs   │
└──┬──┘ └──┬──────┘
   │       │
┌──┴───────┴──┐
│   Deploy    │
│  to Staging │
└──────┬──────┘
Yes   No
┌──────┴──────┐
│  Smoke Test │
│  Pass?      │
└──┬───────┬──┘



┌──┴────┐ ┌┴────────┐
│Deploy │ │ Rollback │
│  Prod │ │          │
└───────┘ └──────────

Yes      No


Review deployment logs after each release.