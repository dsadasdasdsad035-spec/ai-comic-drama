import { useCallback, useEffect, useState } from 'react'
import { Bot, Brain, Clock, FolderOpen, MessagesSquare, Plug, Radar } from 'lucide-react'
import type { BotProfile } from './botP1Types'
import { listBotsApi } from './botP1Api'
import { listBotArtifactsApi } from './botP2Api'
import { subscribeBotEventFrames, useBotTaskStore } from './botTaskApi'
import ArtifactDrawer from './ArtifactDrawer'
import BotGroupChat from './BotGroupChat'
import BotRosterPanel from './BotRosterPanel'
import BotSessionDrawer from './BotSessionDrawer'
import ConnectorManagerPanel from './ConnectorManagerPanel'
import ItemDetailDrawer from './ItemDetailDrawer'
import LookAroundPanel from './LookAroundPanel'
import MemoryManagerPanel from './MemoryManagerPanel'
import TriggerManagerPanel from './TriggerManagerPanel'
import './botP2.css'

type BotTabKey = 'groups' | 'roster' | 'triggers' | 'memory' | 'connectors' | 'look-around'

export default function BotWorkspaceView() {
  const [activeTab, setActiveTab] = useState<BotTabKey>('groups')
  const [experts, setExperts] = useState<BotProfile[]>([])
  const [memoryTargetBotId, setMemoryTargetBotId] = useState<string | null>(null)
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null)
  const [artifactDrawerOpen, setArtifactDrawerOpen] = useState(false)
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null)
  const [artifactCount, setArtifactCount] = useState<number>(0)
  const [sessionDrawerBot, setSessionDrawerBot] = useState<BotProfile | null>(null)
  const [sessionDrawerInitialSessionId, setSessionDrawerInitialSessionId] = useState<string | null>(null)
  const botStore = useBotTaskStore()

  const refreshBots = useCallback(async () => {
    try {
      const list = await listBotsApi()
      setExperts(list)
    } catch {
      setExperts([])
    }
  }, [])

  const refreshArtifactCount = useCallback(() => {
    void listBotArtifactsApi({ includeContent: false, limit: 100 })
      .then((list) => setArtifactCount(list.length))
      .catch(() => {})
  }, [])

  useEffect(() => {
    void refreshBots()
    refreshArtifactCount()
  }, [refreshBots, refreshArtifactCount])

  useEffect(() => {
    return subscribeBotEventFrames((frame) => {
      if (frame.eventType === 'artifact.cleared') {
        setArtifactCount(0)
        return
      }
      if (
        frame.eventType === 'artifact.created' ||
        frame.eventType === 'artifact.updated' ||
        frame.eventType === 'artifact.deleted'
      ) {
        refreshArtifactCount()
      }
    })
  }, [refreshArtifactCount])

  const handleOpenArtifact = useCallback((artifactId: string) => {
    setSelectedArtifactId(artifactId)
    setArtifactDrawerOpen(true)
  }, [])

  const handleOpenMemory = useCallback((botId: string) => {
    setMemoryTargetBotId(botId)
    setActiveTab('memory')
  }, [])

  const handleOpenBotSession = useCallback((bot: BotProfile, sessionId?: string) => {
    setSessionDrawerBot(bot)
    setSessionDrawerInitialSessionId(sessionId?.trim() || null)
  }, [])

  return (
    <div className="bot-workspace">
      <div className="bot-ws-subbar">
        <div className="bot-ws-tablist" role="tablist" aria-label="Bot 协作模块">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'groups'}
            className={`bot-ws-tab ${activeTab === 'groups' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('groups')}
          >
            <MessagesSquare size={15} />
            <span>多 Bot 群聊</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'roster'}
            className={`bot-ws-tab ${activeTab === 'roster' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('roster')}
          >
            <Bot size={15} />
            <span>机器人管理</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'triggers'}
            className={`bot-ws-tab ${activeTab === 'triggers' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('triggers')}
          >
            <Clock size={15} />
            <span>自动化触发器</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'memory'}
            className={`bot-ws-tab ${activeTab === 'memory' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('memory')}
          >
            <Brain size={15} />
            <span>分层记忆</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'connectors'}
            className={`bot-ws-tab ${activeTab === 'connectors' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('connectors')}
          >
            <Plug size={15} />
            <span>外部连接器</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'look-around'}
            className={`bot-ws-tab ${activeTab === 'look-around' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('look-around')}
          >
            <Radar size={15} />
            <span>主动巡检</span>
          </button>
        </div>

        <div className="bot-ws-tools">
          <button
            type="button"
            className="bot-ws-artifact-btn"
            onClick={() => {
              setSelectedArtifactId(null)
              setArtifactDrawerOpen(true)
            }}
            title="打开 Artifact 交付物抽屉"
          >
            <FolderOpen size={14} />
            <span>Artifact 交付物</span>
            {artifactCount > 0 && (
              <span className="bot-ws-artifact-count bot-mono">{artifactCount}</span>
            )}
          </button>
        </div>
      </div>

      <div className="bot-ws-content">
        {activeTab === 'groups' && (
          <BotGroupChat
            experts={experts}
            onOpenItem={(id) => setSelectedItemId(id)}
            onOpenArtifact={handleOpenArtifact}
            onArtifactCreated={() => refreshArtifactCount()}
            onBotsChanged={refreshBots}
            onOpenRoster={() => setActiveTab('roster')}
            onOpenBotSession={handleOpenBotSession}
          />
        )}
        {activeTab === 'roster' && (
          <BotRosterPanel
            bots={experts}
            onBotsChanged={refreshBots}
            onOpenMemory={handleOpenMemory}
            onOpenBotSession={handleOpenBotSession}
          />
        )}
        {activeTab === 'triggers' && <TriggerManagerPanel experts={experts} />}
        {activeTab === 'memory' && (
          <MemoryManagerPanel
            experts={experts}
            initialBotId={memoryTargetBotId || undefined}
          />
        )}
        {activeTab === 'connectors' && <ConnectorManagerPanel />}
        {activeTab === 'look-around' && (
          <LookAroundPanel onOpenItem={(id) => setSelectedItemId(id)} />
        )}
      </div>

      {selectedItemId != null && (
        <ItemDetailDrawer
          itemId={selectedItemId}
          streamingByJobId={botStore.streamingByJobId}
          onClose={() => setSelectedItemId(null)}
        />
      )}

      <ArtifactDrawer
        open={artifactDrawerOpen}
        initialArtifactId={selectedArtifactId}
        onArtifactsChanged={refreshArtifactCount}
        onClose={() => {
          setArtifactDrawerOpen(false)
          setSelectedArtifactId(null)
          refreshArtifactCount()
        }}
      />

      <BotSessionDrawer
        bot={sessionDrawerBot}
        initialSessionId={sessionDrawerInitialSessionId}
        onClose={() => {
          setSessionDrawerBot(null)
          setSessionDrawerInitialSessionId(null)
        }}
        onOpenArtifact={handleOpenArtifact}
      />
    </div>
  )
}
