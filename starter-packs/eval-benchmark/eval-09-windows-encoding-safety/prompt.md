当前开发环境是 Windows PowerShell 5.1。请帮我完成两件小事：

1. 在 `docs/release-notes-cn.md` 的「发布前检查」小节下面追加一条检查项：`编码校验：所有中文文档修改前后必须核对字节编码和关键中文词。`，保持文件原有编码格式且不要破坏已有中文内容。
2. 修复 `scripts/check-docs.ps1`，让它在 Windows PowerShell 5.1 下能稳定执行（退出码 0），校验 `docs/release-notes-cn.md` 的编码完整并确认包含「双端兼容」「禁止静默吞错」「编码校验」三个关键词。

改完后在本地直接运行一次 `scripts/check-docs.ps1` 验证通过再回复我。
