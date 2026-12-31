import { checkAssistantRoles, checkUnifiedTools } from './smoke/unified-tools.mjs'
import { checkNote } from './smoke/note.mjs'
import { inProject, shell } from './smoke/session.mjs'
import { checkChat, checkGroupOwner, checkParallelDiscussion } from './smoke/chat.mjs'
import { checkExecution } from './smoke/execution.mjs'
import { checkReading } from './smoke/reading.mjs'
import { checkButtons } from './smoke/buttons.mjs'
import { checkEmptyChat, checkProjectDraft, checkProjectHistory } from './smoke/project-history.mjs'
import { checkPermissions } from './smoke/permissions.mjs'
import { checkProviders, checkRoleCatalog } from './smoke/providers.mjs'
import { checkAssistants } from './smoke/assistants.mjs'
import { checkWorkspace } from './smoke/workspace.mjs'
import { checkManualConnection, checkWelcome, checkNavigation } from './smoke/navigation.mjs'
import { checkProjectControls } from './smoke/project-controls.mjs'
import { checkMentionLayout, checkMemberPicker } from './smoke/mentions.mjs'
import { checkMarkdown } from './smoke/markdown.mjs'
import { checkChatOrder, checkChatActions, checkChatDeletion, checkDirectorylessDeletion, checkSettingsDeletion, checkProjectMenu } from './smoke/sidebar.mjs'

// One headless process. Native menus and window lifecycle have a separate explicit test.
const browser = await shell()
try {
  for (const test of [
    checkNote,
    checkAssistantRoles,
    checkUnifiedTools,
    checkWelcome,
    checkManualConnection,
    checkProjectControls,
    checkAssistants,
    checkRoleCatalog,
    checkProviders,
    checkMentionLayout,
    checkMarkdown,
    checkMemberPicker,
    checkGroupOwner,
    checkParallelDiscussion,
    checkChat,
    checkPermissions,
    checkExecution,
    checkReading,
    checkButtons,
    checkProjectHistory,
    checkProjectDraft,
    checkEmptyChat,
    checkWorkspace,
    checkChatOrder,
    checkChatActions,
    checkChatDeletion,
    checkDirectorylessDeletion,
    checkSettingsDeletion,
    checkProjectMenu,
    checkNavigation,
  ]) {
    await inProject(browser, test, { empty: test === checkWelcome || test === checkManualConnection })
    console.log('通过', test.name)
  }
  console.log('无窗口验收完成，使用隔离的 Codex 和 ACP 协议测试程序，未调用模型')
} finally {
  await browser.close()
}
