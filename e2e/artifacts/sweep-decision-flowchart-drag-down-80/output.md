# Deployment Decision Flow



Yes   No



┌──────────┐
│  Start   │
└──────────┘

┌──────────┐
│  Tests   ├──────┐
│  Pass?   │ix    │
├─────┬─┬──┘ugs   │
└──┬──┘ └──┬──────┘
   │       │
┌──┴───────┴──┐
│   Deploy    │
│  to Staging │
└──────┬──────┘

┌──────┴──────┐
│  Smoke Test │
│  Pass?      │
└──┬───────┬──┘
Yes      No


┌──┴────┐ ┌┴────────┐
│Deploy │ │ Rollback │
│  Prod │ │          │
└───────┘ └──────────
Review deployment logs after each release.