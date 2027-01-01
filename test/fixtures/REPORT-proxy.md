# X / Instagram 匿名可下载性复测报告（代理轮，vm-probe）

日期：2027-01-01；任务 task_7709a205a675（前轮 task_81cfc4d41550 直连全不可达，主人自行开启代理后复测）。
方式：只读使用现有代理；未修改任何代理/系统设置，未启动或关闭 Clash；只读仓库、只写 TEMP、无 git 写操作。

## 代理状态（复测开始时检测）
- 系统代理：ProxyEnable=1，ProxyServer=127.0.0.1:7897，无 PAC。
- 端口 7897：OPEN；进程 clash-verge (37360)、verge-mihomo (37220)、clash-verge-service (5200) 均为主人自行启动，本工位未触碰。
- 环境变量：DSH_VIDEO_MODE_PROXY / HTTP(S)_PROXY / ALL_PROXY 仍为空（进程/用户/机器级）。
- yt-dlp（vendor 2026.12.12）自动读系统代理；Node 探测显式 --proxy http://127.0.0.1:7897（CONNECT 隧道）。

## 目标（web_search 检索的真实公开内容，短链经代理解析）
- X 视频：t.co/3HXJGt51DE → x.com/astro_Pettit/status/2091240205353120191/video/1（2026-08 极光）；pic.twitter.com/leUufKFnBB → twitter.com/astro_Pettit/status/1876154709519806543/video/1（2025-01-06 极光，8.5s，279.5万播放）。
- X 图片：t.co/mWHTK7MNn6 → x.com/NASA/status/1914819121499226586/photo/1（EZIE 首光照片，实为图片推文）；pic.twitter.com/xVM3HisSUb → status/1896900808073248852；pic.twitter.com/NB3gq8dxuf → status/1874686037815165024。
- IG 视频：reel/DLUHNmfMksD（nasakennedy Ax-4 发射）、reel/DGdeih9S_28（nasauniverse 英仙座）、reel/DRclQBeieFN（nasaames 黑洞）。
- IG 图片：p/DJ7Gw5eTuWN（nasa 火星/Deimos）、p/DHXtu_2u_nH（nasaastronauts Crew-9）。

## 链路 1：X 视频 —— 匿名可用，免登录 ✅
- yt-dlp -F 走 guest token + GraphQL，全程无 cookie/登录提示。
- 2091240205353120191 画质：http-632 320x568 / http-950 480x852 / http-2176 720x1280 / http-10368 1080x1920 / http-25128 2160x3840（4K，~74.7MiB）+ 对应 hls avc1 变体（hls-178/358/825/7380/25315）。
- 1876154709519806543 画质：http-256 368x270 / http-832 490x360 / http-2176 980x720 + hls-168/537/1818（video only）+ 独立音轨 hls-audio 32/64/128k；--dump-json 成功（duration 8.508s，view 2,795,152，like 27,153，comment 620，repost 4,656）。
- 真实下载验证：-f http-256 → TEMP\x-video-min.mp4，186,917B，ftyp/isom 合法 mp4。
- 注：NASA EZIE 推文是图片推文，yt-dlp 报 "Media #1 is not a video"（预期行为）。

## 链路 2：X 图片 —— syndication 端点 403；爬虫 UA SSR 替代路线匿名可用 ✅（原图直下载已验证）
- syndication：cdn.syndication.twimg.com/tweet-result 对 id=1914819121499226586 / 1896900808073248852 / 1874686037815165024 / 20，带与不带计算 token（react-tweet 算法 ((id/1e15)*π).toString(36) 去 0 去点）、多种 UA/Referer，全部 HTTP 403 {"error":"Forbidden."}（~22B，~300ms）→ 该端点当前对本环境匿名请求一律拒绝（网络可达，服务端拒绝）。
- 替代：以 Twitterbot/1.0、WhatsApp、facebookexternalhit UA GET https://x.com/NASA/status/1914819121499226586 → 200 SSR HTML（~67KB），含 og:image 与 pbs.twimg.com/media/GpLN1ScXQAAL-FG?format=jpg&name=small/medium/large（及 webp）。
- pbs 原图：HEAD https://pbs.twimg.com/media/GpLN1ScXQAAL-FG?format=jpg&name=orig（无 Referer）→ 200，content-type image/jpeg，Content-Length 4,135,829，access-control-allow-origin: *，cross-origin-resource-policy: cross-origin → 无防盗链。
- 真实下载：GET orig → 4,135,829B / 2.14s，JPEG magic ffd8ff，尺寸 7005x4669（原图）→ TEMP\x-img-orig.jpg。

## 链路 3：IG 视频 —— 匿名可用，无登录墙 ✅
- yt-dlp -F 三个公开 Reels 均 "Checking post accessibility" 通过 + "Downloading JSON metadata" 成功，无 cookie/登录提示。
- DLUHNmfMksD：dash-…a m4a 45k + progressive 1/2/3（mp4）+ dash vp9 360x640 (109k) / 480x854 (326k)。
- DGdeih9S_28：m4a 87k + progressive 1/2/3 + dash vp9 360x640 (108k) / 540x960 (295k) / 720x1280 (542k) / 1080x1920 (747k)。
- DRclQBeieFN：m4a 63k + progressive 1/2/3 + dash vp9 720x1280 多码率 (123k–924k) / 1080x1920 (1256k)。
- 真实下载验证：-f 1（progressive 最低档）→ TEMP\ig-video-min.mp4，1,548,108B，ftyp/isom 合法 mp4。
- 高画质为 DASH 分离流（vp9 视频 + m4a 音频），需合并；未测私密/年龄限制帖。

## 链路 4：IG 图片 —— embed/__a=1 登录墙；legacy /media/?size=l 匿名可用 ✅（已实际下载）
- /p/DJ7Gw5eTuWN/ 与 /embed/（浏览器 UA）：200 但返回 ~488KB 未登录 SPA 壳页，仅 static.cdninstagram.com 静态资源，无帖子媒体 URL（无 display_url/og:image/EmbeddedMedia）；/p/DHXtu_2u_nH 同。
- /embed/（facebookexternalhit UA）：200 ~100KB，仍无帖子媒体，仅 150x150 头像 URL。
- ?__a=1&__d=dis：404 "Page Not Found"，html class "not-logged-in" → 端点对匿名已死。
- legacy /p/<code>/media/?size=l：302 → scontent.cdninstagram.com/v/t51.75761-15/…_n.jpg?stp=dst-jpg_e35_s1080x1080…（真实媒体直链）；跟随下载 200 → TEMP\ig-img-test.jpg，163,339B，JPEG 1080x810；第二帖 DHXtu_2u_nH 亦 302。上限 1080（IG feed 限制），轮播帖该端点只给首图。
- yt-dlp 对图片帖：匿名可读元数据（accessibility+JSON 成功），但本版不提取图片格式（"There is no video in this post"）。

## 建议
1. 四条链路在代理下均匿名可用、免登录：功能应复用现有 DSH_VIDEO_MODE_PROXY/系统代理识别链路作为前置（与 YouTube 一致），无代理时明确报「网络不可达」而非「需登录」。
2. X 图片不要依赖 syndication（已 403）：用爬虫 UA（Twitterbot/WhatsApp）请求推文页拿 SSR og:image/pbs media URL，再 pbs?format=jpg&name=orig 原图直下载（无防盗链、CORS *，已验证 7005x4669 原图）；X 视频 yt-dlp 匿名提取最高 4K。
3. IG 视频 yt-dlp 匿名 DASH（最高 1080x1920，vp9+m4a 需合并）；IG 图片用 /p/<code>/media/?size=l 302 直链（最高 1080、轮播仅首图），如需轮播全部/原图需另解析 yt-dlp 已能匿名拿到的 GraphQL 元数据（本轮未实现）。

## 产物（仅 TEMP）
C:\Users\小杰\AppData\Local\Temp\vm-probe\：REPORT-proxy.md、worker-done-body-2.txt、probe.mjs、x-F-proxy-1..3.log、x-video-dump.json/.err、x-video-min.mp4/.log、x-img-orig.jpg、x-syndication-proxy.log、syn-*.json（5 个 403 样本）、resolve-*.log、x-page-ua1..3.html、ig-F-proxy-1..3.log、ig-video-min.mp4/.log、ig-img-test.jpg、ig-embed-proxy-1..2.log、ig-embed-body.html、ig-embed-crawler.html、ig-image-F.log（及前轮直连日志）。

## 声明
未修改、新建或删除仓库内任何文件（git status --porcelain 为空）；未修改任何代理/系统设置；未启动或关闭 Clash（进程均为主人自启）；无 git 写操作、无需 commit；未触碰 .dsh profiles；未规避登录墙/验证码（IG 登录墙如实记录，仅使用公开 legacy 端点与公开 SSR 页面）。
