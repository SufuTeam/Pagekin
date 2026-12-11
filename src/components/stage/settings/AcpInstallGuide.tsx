import { Copy, ExternalLink } from 'lucide-react'
import { ACP_PLATFORM_PRESETS, type AcpPlatformId } from '../../../shared/acp-config'
import { useLocaleStore } from '../../../stores/locale-store'
import { openModelProviderResource } from '../../settings/model-provider-resource'
import { Button } from '../../ui/Button'
import { toast } from '../../ui/Toast'

const NPM_TOOLS = {
  'acp-codex': { package: '@openai/codex', login: 'codex', name: 'Codex' },
  'acp-claude': { package: '@anthropic-ai/claude-code', login: 'claude', name: 'Claude Code' },
} as const

function InstallCommand({ command }: { command: string }) {
  const text = useLocaleStore(s => s.text)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      toast.success(text('已复制命令', 'Command copied', 'コマンドをコピーしました'))
    } catch {
      toast.error(text('复制失败，请选中命令手动复制。', 'Copy failed. Select the command to copy it manually.', 'コピーできませんでした。コマンドを選択して手動でコピーしてください。'))
    }
  }

  return (
    <div className="stage-acp-command">
      <code>{command}</code>
      <Button variant="text" size="sm" onClick={() => void copy()}
        aria-label={text(`复制命令 ${command}`, `Copy command ${command}`, `コマンドをコピー：${command}`)}>
        <Copy size={14} aria-hidden="true" />
        {text('复制', 'Copy', 'コピー')}
      </Button>
    </div>
  )
}

export default function AcpInstallGuide({ provider }: { provider: AcpPlatformId }) {
  const text = useLocaleStore(s => s.text)
  const isWindows = navigator.userAgent.includes('Windows')
  const terminal = isWindows ? 'PowerShell' : text('终端', 'Terminal', 'ターミナル')
  const npmInstall = isWindows ? 'npm.cmd install -g' : 'npm install --global --prefix "$HOME/.npm-global"'
  const npmTool = provider === 'acp-antigravity' ? null : NPM_TOOLS[provider]
  const adapterPackage = ACP_PLATFORM_PRESETS[provider].fallbackNpxPackage
  const login = npmTool && (isWindows ? `${npmTool.login}.cmd` : `"$HOME/.npm-global/bin/${npmTool.login}"`)

  return (
    <ol className="stage-acp-install-steps">
      {npmTool ? (
        <>
          <li>
            {text('安装 Node.js LTS。', 'Install Node.js LTS.', 'Node.js LTS をインストールします。')}
            <Button variant="text" size="sm" onClick={() => void openModelProviderResource('node-download', text)}>
              {text('下载 Node.js', 'Download Node.js', 'Node.js をダウンロード')}<ExternalLink size={13} aria-hidden="true" />
            </Button>
          </li>
          <li>
            {text(`新开一个 ${terminal} 窗口，安装命令行工具和 ACP 适配器。`, `Open a new ${terminal} window and install the CLI and ACP adapter.`, `新しい ${terminal} ウィンドウを開き、CLI と ACP アダプターをインストールします。`)}
            <InstallCommand command={`${npmInstall} ${npmTool.package} ${adapterPackage}`} />
          </li>
          <li>
            {text(`启动 ${npmTool.name} 并按提示登录。`, `Start ${npmTool.name} and follow the sign-in prompts.`, `${npmTool.name} を起動し、案内に従ってログインします。`)}
            <InstallCommand command={`${login}${provider === 'acp-codex' ? ' login' : ''}`} />
          </li>
        </>
      ) : (
        <>
          <li>
            {text(`在 ${terminal} 中安装 Antigravity CLI。`, `Install Antigravity CLI in ${terminal}.`, `${terminal} で Antigravity CLI をインストールします。`)}
            <Button variant="text" size="sm" onClick={() => void openModelProviderResource('antigravity-cli-install', text)}>
              {text('官方安装指南', 'Official installation guide', '公式インストールガイド')}<ExternalLink size={13} aria-hidden="true" />
            </Button>
            <InstallCommand command={isWindows
              ? 'irm https://antigravity.google/cli/install.ps1 | iex'
              : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'} />
          </li>
          <li>
            {text('新开一个终端窗口，登录 Google 账号。', 'Open a new terminal window and sign in with Google.', '新しいターミナルを開き、Google アカウントでログインします。')}
            <InstallCommand command="agy acp --login" />
          </li>
        </>
      )}
      <li>{text('回到书童，点击「重新检测」，然后测试连接。如果刚装好仍检测不到，重启书童再试。', 'In Pagekin, re-check and then test the connection. If the tool is still missing right after installation, restart Pagekin.', '書童に戻って「再検出」を押し、接続をテストします。インストール直後に検出されなければ、書童を再起動してください。')}</li>
    </ol>
  )
}
