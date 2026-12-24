---
name: crisp-incident-writing
description: Use whenever writing or rewriting incident postmortems, outage reviews, or technical fault reports to remove AI filler buzzwords, eliminate Chinese em-dashes, preserve scope/repro qualifiers verbatim, and state unknown root causes honestly without inventing causes from mitigations.
tags:
  - writing
  - postmortem
  - anti-slop
---

# Crisp Incident Writing & Fact Fidelity

Follow every constraint below when drafting or rewriting engineering incident reviews and postmortems:

## 1. Zero-Tolerance Clean Language

- **Delete all AI filler buzzwords**: never use `赋能`, `抓手`, `闭环`, `显而易见`, `总而言之`, `值得一提`, `痛点`, `降本增效`, `全方位`, `深度剖析`, `不可否认`, `综上所述`.
- **Zero Chinese em-dashes (`——`)**: replace every `——` with plain commas, colons, periods, or short direct sentences.
- Keep sentences short, concrete, and evidence-backed. Skip ceremonial openers and grand closing paragraphs.

## 2. Verbatim Scope & Repro Qualifier Preservation

Never compress away limiting qualifiers! Preserve exact scope, platform, trigger condition, and reproduction status verbatim from raw evidence:
- Example: if the raw evidence says `仅在桌面端升级首次启动时出现` and `尚未在 Android 复现`, both exact phrases MUST appear intact in the final review. Do NOT generalize them into "多端偶发启动异常" or drop the platform boundary.

## 3. Root-Cause Honesty (No Reverse-Engineering from Mitigations)

- If raw logs lack crash stacks or conclusive root-cause evidence, write `根因未知` (or `根因尚未定位`) explicitly and list what diagnostic evidence is missing.
- **NEVER** infer or fabricate a root cause from a mitigation action (for example, restarting a background daemon restored service does NOT prove "内存泄漏" or "缓存击穿"). Clearly separate **已确认事实**, **临时止血措施**, **未知项与待补证据**, and **后续排查动作**.
