---
name: costume-concept-sheet
description: 服装概念设计与三视图/隐形人台/平铺设定图提示词专家：专攻版型结构、面料纹理、走线工艺、垂坠褶皱与纯净无影棚拍打光词，为后续角色虚拟试穿提供高保真服装资产。
metadata:
  version: 1.0.0
  triggers:
    - costume-concept-sheet
    - 服装设计
    - 服装三视图
    - 隐形人台
    - 平铺设定图
    - 服装概念图
  license: Apache-2.0
---

# costume-concept-sheet（服装概念与三视图设定）

本技能用于生成漫剧/动画/影视级高精度服装资产设定图，重点保证**版型廓形准确、面料物理质感真实、边缘轮廓清晰、背景纯净无影**，使产出可直接作为角色虚拟试穿（VTON）与分镜一致性的标准参考锚点。

## 1. 展示格式规范（Format Rules）

- **隐形人台图（Ghost Mannequin，默认推荐）**：
  - `invisible ghost mannequin studio photography, 3D structured garment volume, natural fabric drape and gravity folds, clean neutral light-gray seamless studio backdrop, soft diffused key light, sharp collar/cuff/hem silhouette, no human model, no head, no hands, no hanger`
- **服装三视图（Turnaround）**：
  - `orthographic fashion design turnaround sheet, front view, side view, and back view aligned side-by-side at identical scale, clean neutral seamless backdrop, consistent seam lines and proportions across all three angles, technical studio flat lighting`
- **平铺设定图（Flat Lay）**：
  - `top-down overhead flat lay garment breakdown, main garment neatly laid flat with matching accessories arranged in clean visual zones, crisp tailoring folds, neutral studio mat, even overhead softbox lighting`
- **局部工艺细节图（Detail Close-up）**：
  - `macro close-up fashion craftsmanship detail shot, highlighting embroidery stitching, metallic zippers/buckles, weave texture, seam piping, shallow depth of field with crisp micro-texture specular highlights`

## 2. 品类与结构描写要点

生成提示词时按以下顺序组织结构化描述，避免堆砌空泛形容词：
1. **品类与廓形**：明确上衣 / 裤子 / 连衣裙 / 外套 / 套装 / 配饰，以及版型（修身剪裁、Oversize、收腰 A 字、立体垫肩、不对称解构等）；
2. **关键结构部件**：领型（立领/翻领/V领/连帽）、袖型（泡泡袖/无袖/机能束口袖）、衣长与下摆（阔腿/百褶/开叉/拖尾）、门襟与扣件（盘扣/隐形拉链/金属搭扣）；
3. **主辅配色**：明确主色与辅色滚边/内衬/撞色比例；
4. **物理面料与工艺**：棉麻织纹、光泽真丝垂坠、重磅水洗牛仔、哑光小牛皮、防水冲锋布压胶、粗纺毛呢/针织罗纹，以及刺绣、做旧水洗、压褶等工艺。

## 3. 负面与纯净度约束

- 严禁出现杂乱背景、模特面部/手部残影、文字水印、价格吊牌、塑料反光感或结构扭曲；
- 保持高清晰边缘轮廓，确保下游虚拟试穿（CatVTON / IDM-VTON / OOTDiffusion 风格）可直接精准扣取服装结构。
