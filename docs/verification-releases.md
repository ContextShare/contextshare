# Release verification

Continue the [round log](LLM_CHECK.md#current-round-log) here. Record
the push revision, Jenkins results and observed deployment after rollout.

## 0.4.80 · December 30, 2026

Push `32767fc` started Jenkins 252. All 81 standalone, 825 application
and 573 database checks passed. Jenkins verified the adapters, desktop
and phone workflows, and the backup restore.

After the five package publications, Jenkins 253 and 254 passed the 54
integration checks and the deployment checks. Job 254 verified Approval
`c1d15ad`, Artifacts `d5dc5bf`, Rules `720a231`, Search `8074945` and
Stats `a37d7df`. All six consumers use CDK `61affcf`. The healthy app
and broker matched the push. PostgreSQL was healthy.
