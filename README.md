# Mio 运动

把 Tractive 导出的 GPX 变成每天的活动圆环、散步记录和趋势。装在 iPhone 主屏幕上，像普通 App 一样全屏打开；数据只存在手机里，不会上传，断网也能打开。

## 一次性部署（让手机能装上）

iPhone 只能从 https 网址安装网页 App，所以这个文件夹需要放到一个静态网站上。文件夹里只有程序，没有任何轨迹数据，公开也不会泄露位置。

**GitHub Pages（推荐，免费）**

```bash
cd app
git init && git add . && git commit -m "Mio 运动"
gh repo create mio-activity --public --source . --push
gh api -X POST repos/{owner}/mio-activity/pages -f "source[branch]=main" -f "source[path]=/"
```

一两分钟后网址是 `https://<你的 GitHub 用户名>.github.io/mio-activity/`。

**不想用 GitHub：** 打开 app.netlify.com/drop，把整个 `app` 文件夹拖进去，也能拿到一个网址。

## 装到 iPhone

1. 用 **Safari** 打开上面的网址
2. 点底部的分享按钮（方框加向上箭头）
3. 选「添加到主屏幕」

## 自动同步（推荐）

私有仓库 `mio-data` 里的 GitHub Actions 每小时登录 Tractive 拉一次数据。设置一次以后，打开 App 就是最新的，不用再导出导入：

1. 在 mio-data 仓库的 Settings → Secrets and variables → Actions 里添加 `TRACTIVE_EMAIL` 和 `TRACTIVE_PASSWORD`
2. 在 github.com/settings/personal-access-tokens/new 新建 Fine-grained token：只选 mio-data 仓库，Contents 只读，Actions 读写
3. 把令牌粘贴到 App 的「设置 → 自动同步」

详细说明见 mio-data 仓库的 README。

## 手动导入（不用自动同步时）

1. 遛狗时在 Tractive 里打开 **LIVE**（2 到 4 秒记录一次；不开的话约 10 分钟才一个点，算不出速度和分段）
2. 用 Safari 打开 Tractive 网页版，在历史轨迹里导出当天的 GPX，文件会存到「文件」App
3. 打开 Mio 运动，点右上角 **+**，选「选取文件」，选中 GPX（可以多选，重复导入同一天没关系）

导入的数据保存在手机里。换手机或清理前，在「设置 → 备份全部数据」存一份。

## 三个圆环

| 圆环 | 含义 | 默认目标 |
|---|---|---|
| 外圈 | 距离（已滤除静止时的 GPS 漂移和坐车的路程） | 2 km |
| 中圈 | 活动分钟（优先用 Tractive 项圈传感器的数据，没有时用 GPS） | 跟随 Tractive 的建议 |
| 内圈 | 散步次数 | 2 次 |

目标在「设置」里改。

## 运动名称

App 会自动起名：地点加上 Mio 做了什么，比如「Tom Bass 狗公园撒欢」「家附近散步」。狗公园会带上具体的名字。

- 地点：家附近 400 m 内叫「家附近」；其他地方用 OpenStreetMap 查是不是在狗公园或公园里。只发送运动中心的大致位置，每个地方查一次，结果存在手机上。可以在「设置 → 运动名称」里关掉。
- 动作：快跑次数多、或者在小范围里来回跑叫「撒欢」，小范围里慢慢转叫「玩耍」，快跑占三成以上叫「跑步」，其余叫「散步」。

想自己起名，在运动详情页点右上角的笔。名字会跟着备份一起保存。

## 纪录

底部「纪录」页像 Apple「健身」的奖章墙：

- 顶部三个圆环比较最近 7 天（或今天）的最好成绩和历史纪录：速度、冲刺、一天距离。
- 个人纪录：最快速度、最长冲刺、跑得最多、最远一次、最长时间、冲刺最多、一天最远、连续运动，每项一枚奖章。
- 成就：5K、10K、半马、全马、百次冲刺、一周不落、狗公园常客、早起、夜游等，没拿到的是灰色，外圈显示进度。
- 点奖章会弹出详情：速度表、冲刺路线、轨迹图等，可以直接跳到那次运动。
- 最下面的 24 小时表盘显示 Mio 一般什么时候出门。

- 最高速度：最快的 4 秒，要 GPS 定位和项圈自己测的速度都认可（取两者较低的），这样不会被平滑削低，也不会被单个跳点抬高。
- 冲刺：至少 4 秒都快过 10.8 km/h（3 m/s），判断方法同上。
- 速度曲线和各档速度的时间：不做平滑，而是把两种数据合在一起。每个定位点用项圈自己测的瞬时速度；两个点之间按实际位移补出中间的快慢。GPS 误差分别处理：站着不动时的定位抖动先扣掉，狗不可能跑出来的位移当作定位跳点不用，周围没有相应位移的单个高读数当作项圈晃动压低。没有项圈读数的旧 GPX 文件仍然用平滑的办法。

速度单位（km/h 或 mph）在「设置 → 显示」里切换，距离仍然用公里。

## 用 Google 地图（可选）

默认用免费的 Esri 地图。想换成 Google 地图：

1. 打开 console.cloud.google.com，新建一个项目
2. 按提示开通结算（要绑定信用卡；个人使用量在每月免费额度内，正常不会扣费）
3. 「API 和服务 → 库」里启用 **Maps JavaScript API**
4. 「API 和服务 → 凭据 → 创建凭据 → API 密钥」
5. 编辑这个密钥：「应用限制」选「网站」，填 `https://<你的 GitHub 用户名>.github.io/*`；「API 限制」只勾 Maps JavaScript API
6. 复制密钥，打开 App 的「设置 → 地图服务」选 Google 地图，粘贴密钥

密钥只保存在手机上，备份文件里也不会包含。

## 更新 App

改完代码后，把 `sw.js` 第一行的 `VERSION` 改个数字（比如 `mio-v2`），再推送到 GitHub。手机上打开两次 App 就会换成新版本。

## 文件

- `index.html` / `app.css` / `app.js`：界面
- `engine.js`：分析算法（漂移过滤、步态、分段、乘车识别），和电脑版 `mio-activity.html` 用的是同一套
- `sw.js`：离线缓存（程序文件，以及看过的地图）
- `leaflet.js` / `leaflet.css`：地图组件 Leaflet 1.9.4
