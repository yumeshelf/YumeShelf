<div align="center">
  <img src="assets/yumeshelf_icon_highres_4096.png" alt="YumeShelf" width="180" height="180">
  <h1>YumeShelf</h1>
  <p><b>A game library launcher and save editor for folders that got out of hand.</b></p>

  <p>
    <a href="#english">English</a> |
    <a href="#tiếng-việt">Tiếng Việt</a> |
    <a href="#简体中文">简体中文</a> |
    <a href="#日本語">日本語</a>
  </p>

  <p><a href="https://discord.gg/qFH2ndAESG">Discord</a></p>

  <p><img src="assets/screenshot-library.jpg" alt="YumeShelf library grid" width="100%"></p>
</div>

---

## English

If your games live inside folders named `[v1.2.5]_final_FINAL_pc` and `RJ123456`, YumeShelf puts a lid on it.

Point it at your game folder. It digs out the actual executable, grabs a usable title and icon, and turns the pile into a grid you can launch from ¯\_(ツ)_/¯.

### What It Does

- [x] Platforms
  - [x] Windows
  - [x] Linux
  - [ ] macOS (beta)
- [x] Library
  - [x] Finds executables buried in nested subfolders
  - [x] Cleans uploader tags out of display titles
  - [x] Tracks playtime
  - [x] A bonkable Yume-chan
- [x] Save Editor
  - [x] Auto-finds save folders
  - [x] Edits gold, variables, and switches
  - [x] Translates variable names
- [x] Add-ons
  - [x] Launch Unity games with XUnity.AutoTranslator
  - [x] Keep games running when unfocused (Chromium / NW.js, Win32)
  - [x] Pre-translate RPG Maker MV/MZ games into separate language packs
  - [ ] More in the future

### Quick Start

1. Download the latest build from [GitHub Releases](https://github.com/yumeshelf/YumeShelf/releases/latest).
   - **Windows**: Run `YumeShelf-Setup-<version>.exe`.
   - **Linux**: Download `YumeShelf-<version>.AppImage`, run `chmod +x`, and launch it.
   - **macOS (Beta)**: Open `YumeShelf-<version>.dmg` (Apple Silicon and Intel) and drag YumeShelf to `/Applications`. Gatekeeper blocks first launch, so clear quarantine in Terminal with `xattr -cr /Applications/YumeShelf.app` (add `sudo` if it complains about permissions).
2. Pick your games folder on first launch, or press "I'm lazy" to let YumeShelf create one.
3. Double-click a card to play.

### Fun Facts (and Warnings)

- Apple wants $99/year to let macOS open an app without complaining. I don't own a Mac either, so if something breaks there, open an issue on GitHub.
- Windows code-signing certs cost more than this project makes (which is zero), so SmartScreen or Defender may flag it. Click "More info" -> "Run anyway", or read the source and build it yourself (-_-).

### Building from Source

Requires Node.js >= 22.12 and `pnpm`.

```bash
pnpm install
pnpm start              # Dev mode (main, preload, renderer)
pnpm test               # Build main and run test suites
pnpm run build          # Windows package
pnpm run build:linux    # Linux AppImage and tar.gz
pnpm run package:mac    # macOS universal package
```

### Credits

- **[Detect-It-Easy](https://github.com/horsicq/Detect-It-Easy) / [XPEViewer](https://github.com/horsicq/XPEViewer)** (`horsicq`): Binary inspection heuristics, PE structure analysis, and engine signatures.
- **[XUnity.AutoTranslator](https://github.com/bbepis/XUnity.AutoTranslator)** (`bbepis`): Unity runtime translation architecture.
- **[BepInEx](https://github.com/BepInEx/BepInEx)**: Unity and .NET runtime modding framework.

### Contributing

If you find a bug, test on Linux/macOS, translate something, or send a PR, that actually helps a lot. Details are in [CONTRIBUTING.md](CONTRIBUTING.md), or hop on [Discord](https://discord.gg/qFH2ndAESG) / DM me on [Discord](https://discord.com/users/1440660675314585732).

a star on GitHub would be nice if you find it useful

---

## Tiếng Việt

Nếu bạn chạy file game từ File Explorer và kho game của bạn là một mớ hổ lốn. YumeShelf làm ra đúng để dẹp mớ đó.

Ném cho nó thư mục game, bạn sẽ có một cái launcher đẹp, và tiện, chắc thế :D.

### Tính năng

- [x] Nền tảng
  - [x] Windows
  - [x] Linux
  - [ ] macOS (beta)
- [x] Thư viện game
  - [x] Tìm file chạy nằm sâu trong thư mục con
  - [x] Dọn tag rác của uploader ở tên hiển thị
  - [x] Đếm giờ chơi
  - [x] Gõ móp đầu Yume-chan
- [x] Sửa save
  - [x] Tự dò thư mục save
  - [x] Sửa tiền, biến, switch
  - [x] Dịch tên biến
- [x] Add-on
  - [x] Mở game Unity kèm XUnity.AutoTranslator
  - [x] Giữ game chạy nền khi chuyển cửa sổ (Chromium / NW.js, Win32)
  - [x] Dịch trước game RPG Maker MV/MZ thành gói ngôn ngữ riêng
  - [ ] Thêm sau

### Cài đặt

1. Tải bản mới nhất từ [GitHub Releases](https://github.com/yumeshelf/YumeShelf/releases/latest).
   - **Windows**: Chạy `YumeShelf-Setup-<version>.exe`.
   - **Linux**: Tải `YumeShelf-<version>.AppImage`, chạy `chmod +x` rồi mở.
   - **macOS (Beta)**: Mở `YumeShelf-<version>.dmg` (Apple Silicon và Intel), kéo YumeShelf vào `/Applications`. Tôi vô gia cư nên Gatekeeper sẽ chặn mở. Mở Terminal chạy `xattr -cr /Applications/YumeShelf.app` (thêm `sudo` nếu báo lỗi quyền). Tôi không có Mac để test nên nếu lỗi thì mở issue trên GitHub nhé :v.
2. Lần đầu mở app, chọn thư mục game hoặc nếu bạn lười thì để app tự tạo một cái.
3. Bấm đúp vào game để mở.

### Cảnh báo Antivirus (nếu có)

App mã nguồn mở và không có chữ ký số. Tiền mua chứng chỉ ký app còn đắt hơn doanh thu dự án (0 đồng), nên Windows SmartScreen hay Defender dễ báo nhầm. Bấm "More info" -> "Run anyway" là xong, còn kỹ tính hơn thì tự xem code rồi build.

Báo lỗi, test trên Linux/macOS, dịch thuật hay gửi PR thì tôi sẽ quý bạn vl. Xem [CONTRIBUTING.md](CONTRIBUTING.md) hoặc ghé [Discord](https://discord.gg/qFH2ndAESG).

thấy ổn thì cho xin một star trên GitHub nhé

---

## 简体中文

要是你硬盘里堆满了 `[v1.2.5]_final_FINAL_pc` 和 `RJ123456`，每次想玩还得翻半天找启动程序，YumeShelf 就是来治这个的。

把游戏目录甩给它，自己钻进子目录扒出主程序，把标题里那些乱七八糟的上传标签清掉，再配好图标排成封面墙，点开就能玩 (¬_¬)。

### 功能

- [x] 平台
  - [x] Windows
  - [x] Linux
  - [ ] macOS（测试版）
- [x] 游戏库
  - [x] 自动找到多层子目录里的启动程序
  - [x] 去掉显示标题里的上传标签
  - [x] 记录游玩时长
  - [x] 敲头解压的 Yume-chan
- [x] 存档编辑器
  - [x] 自动找存档路径
  - [x] 修改金币、变量和开关
  - [x] 翻译变量名
- [x] 插件
  - [x] 启动 Unity 游戏时自动挂上 XUnity.AutoTranslator
  - [x] 切后台继续运行（Chromium / NW.js、Win32）
  - [x] 把 RPG Maker MV/MZ 游戏预翻成独立语言包
  - [ ] 后续继续加

### 使用方式

1. 去 [GitHub Releases](https://github.com/yumeshelf/YumeShelf/releases/latest) 下最新版。
   - **Windows**：运行 `YumeShelf-Setup-<version>.exe`。
   - **Linux**：下载 `YumeShelf-<version>.AppImage`，执行 `chmod +x` 后运行。
   - **macOS（测试版）**：打开 `YumeShelf-<version>.dmg`（Apple Silicon / Intel 通用），把 YumeShelf 拖进 `/Applications`。一年 99 刀的 Apple 开发者证书实在买不起，首次打开会被 Gatekeeper 拦住。去终端跑 `xattr -cr /Applications/YumeShelf.app`（提示权限不足就加 `sudo`）。手头压根没 Mac，哪里炸了去 GitHub 提 issue 吧。
2. 首次启动选个游戏目录，或者直接点「我太懒了」让它帮你建一个。
3. 双击游戏卡片开玩。

### 关于杀毒软件误报

开源，没签名。商业代码签名证书比这项目挣的钱（0 块）贵多了，Windows SmartScreen 或 Defender 可能会误报 ╮(╯_╰)╭。点「更多信息」->「仍要运行」就行，不放心就自己拉源码编译。

遇到 bug、能帮忙测 Linux/macOS、想补翻译或者发 PR，看 [CONTRIBUTING.md](CONTRIBUTING.md)，也可以直接来 [Discord](https://discord.gg/qFH2ndAESG)。

觉得还行的话，顺手点个 GitHub star 呗

---

## 日本語

`[v1.2.5]_final_FINAL_pc` とか `RJ123456` が積み上がって、遊ぶ前に毎回 `.exe` を発掘しているなら、だいたい解決します。

ゲームフォルダを渡すと、奥に埋まってる実行ファイルを引っ張り出して、余計なタグを削ったタイトルとアイコン付きのグリッドにまとめます。あとはダブルクリックするだけ (´_ゝ｀)。

### できること

- [x] 対応 OS
  - [x] Windows
  - [x] Linux
  - [ ] macOS（ベータ版）
- [x] ライブラリ
  - [x] 深い階層の実行ファイルを自動で見つける
  - [x] 表示名からアップロード元の余計なタグを削る
  - [x] プレイ時間を記録する
  - [x] ぽこぽこ叩ける Yume-chan
- [x] セーブ編集
  - [x] セーブフォルダを自動で探す
  - [x] 所持金・変数・スイッチを編集する
  - [x] 変数名を翻訳する
- [x] アドオン
  - [x] XUnity.AutoTranslator 付きで Unity ゲームを起動する
  - [x] 非アクティブ時も動き続けさせる（Chromium / NW.js、Win32）
  - [x] RPGツクール MV/MZ のテキストを別言語パックへ事前翻訳する
  - [ ] 今後も追加予定

### 始め方

1. [GitHub Releases](https://github.com/yumeshelf/YumeShelf/releases/latest) から最新版をダウンロード。
   - **Windows**: `YumeShelf-Setup-<version>.exe` を実行。
   - **Linux**: `YumeShelf-<version>.AppImage` を落として、`chmod +x` を付けて起動。
   - **macOS (ベータ版)**: `YumeShelf-<version>.dmg`（Apple Silicon / Intel）を開いて、YumeShelf を `/Applications` にドラッグ。年 99 ドルの Apple Developer 証明書は予算外なので、初回は Gatekeeper に止められます。ターミナルで `xattr -cr /Applications/YumeShelf.app` を叩けば開けます（権限エラーが出たら `sudo` を追加）。実機なしで出してるので、動かなかったら GitHub の issue で投げてください (・_・;)。
2. 初回起動時にゲームフォルダを選ぶか、「面倒くさい」でデフォルトフォルダを作ってもらう。
3. カードをダブルクリックすれば起動。

### ウイルス対策ソフトの警告について

オープンソースで未署名です。商用コード署名証明書はこのプロジェクトの収益（0 円）より普通に高いので。Windows SmartScreen や Defender に引っかかったら「詳細情報」→「実行」でどうぞ。気になる人はソースを読んで自分でビルドしてください。

バグ報告、Linux/macOS の検証、翻訳、PR などは [CONTRIBUTING.md](CONTRIBUTING.md) か [Discord](https://discord.gg/qFH2ndAESG) まで。

役に立ったら GitHub の star をぽちっとしてもらえると助かります
