# DeckCraft Skill

把 PPT 模板拆成资产包，并按模板生成新的 PPTX。由豆包 CLI 调用，模块只负责任务编排与 UI。

## 资产

```
resources/deckcraft/
├── SKILL.md
└── scripts/
    ├── analyze_pptx.py   # 拆解模板 → tokens/components/registry-entry
    └── build_deck.py     # 按 tokens 确定性生成 16:9 PPTX（P0 兜底）
```

## 拆解

```bash
python3 scripts/analyze_pptx.py --input <base.pptx> --out <work>/template --id <template-id>
```

产物：`tokens.json`、`components/<archetype>.json`、`registry-entry.json`。

## 生成

```bash
python3 scripts/build_deck.py --tokens <work>/tokens.json --out <work>/output.pptx \
  --title "<模板名>" --pages 12 --query "<用户需求>"
```

## 进度协议

每完成一个阶段或一页，覆盖写入 `<work>/deck-progress.json`：

```json
{
  "phase": "analyze|outline|assemble|selfcheck|done",
  "message": "第 3/12 页 · 填槽",
  "total": 12,
  "done": 3,
  "output": "<work>/output.pptx",
  "pages": [
    { "index": 1, "title": "封面", "archetype": "cover", "renderMode": "direct_clone", "status": "done" }
  ]
}
```

## 硬约束

1. 只读写任务工作目录，不改输入原件。
2. 坐标、字号、颜色来自模板或 tokens，不编造。
3. 页数超限先拆页，不压字号。
4. 最终必须产出 `<work>/output.pptx`。
