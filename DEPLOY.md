# DataPilot AI 永久在线部署指南（保证 ≥ 2 个月长期可用）

本项目构建产物 `dist/` 为 **100% 纯静态前端应用**（所有统计审计、EDA、5 折 CV 多模型训练与局部可解释性均在浏览器本地沙箱完成，不依赖休眠后端），因此可部署至以下任意免费永久静态托管平台，天然不休眠、不计休眠时长，稳定保活远超 2 个月。

---

## 方案一：Netlify Drop（最简单，10 秒无需命令行）
1. 打开 <https://app.netlify.com/drop>（注册/登录免费账号后项目永久保留，**注意：未登录的匿名 Drop 仅保留 24 小时，务必先免费登录再拖入**）。
2. 将本目录下的 `dist` 文件夹直接拖入浏览器虚线框。
3. 数秒后即可获得形如 `https://datapilot-ai-xxx.netlify.app` 的 HTTPS 永久地址。
4. 可在 Site settings → Change site name 中自定义好记的域名。

## 方案二：Cloudflare Pages（推荐：全球 CDN、国内访问稳定、无休眠）
1. 登录 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Upload assets**。
2. 填写项目名称（如 `datapilot-ai`），上传或拖入本目录的 `dist/` 文件夹。
3. 部署后获得 `https://datapilot-ai.pages.dev` 永久地址，无任何流量休眠限制。

## 方案三：GitHub Pages（最适合课程长期留档）
1. 在 GitHub 新建仓库并推送本目录代码。
2. 打开仓库 `Settings → Pages`，Source 选择 **GitHub Actions**。
3. 已内置 `.github/workflows/deploy-pages.yml`，推送后自动构建并发布至 `https://<username>.github.io/<repo>/`。

---

## 一键回填 URL 到 PPT 与所有 Word 文档
拿到实际线上 URL 后，在 `D:\develop\data-science\期末作业汇报与文档\` 下执行：

```powershell
D:\Dev\Miniconda3\envs\ai-eng\python.exe update_deployed_url.py https://你的实际部署地址
```

脚本会自动更新 PPT 第 8 页访问卡片、生成高清二维码并同步刷新所有配套文档中的链接。
