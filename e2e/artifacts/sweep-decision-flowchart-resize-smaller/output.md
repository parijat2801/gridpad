# Deployment Decision Flow

┌───────┐
│  Start│
└───────┘
┌───────┐
│  Tests│
│  Pass?│
└───────┘


Yes   No

┌──┴──┐ ┌──┴──────┐
│ QA  │ │  Fix    │
│Check│ │  Bugs   │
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