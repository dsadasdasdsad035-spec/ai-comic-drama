---
name: grid-storyboard-plan
description: |
  平台多宫格分镜方案适配指引：将漫剧/短剧分镜脚本（如 novel-storyboard、short-drama-storyboard、short-drama-image-prompts 的产出）
  结构化落盘为平台多宫格分镜提示词方案，联动 list_grid_prompt_plans、save_grid_prompt_plan、update_grid_prompt_plan 工具，
  实现一键生图、拆格与写回画布分镜。
metadata:
  version: 1.0.0
---

# 多宫格分镜方案平台适配指引（grid-storyboard-plan）

当用户在创意会话或 Bot 群聊中要求生成**四宫格 / 九宫格 / 多宫格分镜图提示词方案**并落盘到项目时，按以下流程衔接平台工具：

## 1. 上游技能协作

- 需要先完成剧本拆解、人物设定、分镜规划或画面提示词编写时，可先按需调用 `read_skill` 读取对应开源技能：
  - 小说漫剧流水线：`novel-outline` → `novel-script` → `novel-characters` → `novel-art` → `novel-staging` → `novel-storyboard` → `character-refs`
  - 短剧工业化流水线：`short-drama`、`short-drama-develop`、`short-drama-write`、`short-drama-breakdown`、`short-drama-storyboard`、`short-drama-assets`、`short-drama-image-prompts`、`short-drama-video-prompts`

## 2. 落盘多宫格分镜方案

1. **查看已有方案**：调用 `list_grid_prompt_plans` 确认当前项目是否已有同名或同集方案，避免重复创建。
2. **新建方案**：调用 `save_grid_prompt_plan` 保存结构化多宫格提示词方案（包含网格布局、画面风格锚点、角色外貌锚点与逐格分镜提示词）。
3. **迭代修订**：用户提出局部改格、调景别或换光影时，调用 `update_grid_prompt_plan` 增量更新，不要覆盖未修改的格子。

## 3. 写回画布分镜

- 若用户需要将确认后的分镜同步到项目画布，继续调用内置写回工具 `submit_characters`、`submit_designs`、`submit_shots`、`submit_prompts` 完成落盘。
