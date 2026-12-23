import { useEffect, useState, type ReactNode } from 'react'
import { AppstoreOutlined, FolderOpenOutlined, VideoCameraOutlined,
  RightOutlined, PlusOutlined, HistoryOutlined, ReloadOutlined, FileOutlined,
  PlaySquareOutlined, ArrowRightOutlined } from '@ant-design/icons'
import { Landscape } from './Landscape'
import type { ProjectCatalogEntry } from '../../../project-types'
import { formatTimecode } from '../core/MediaAsset'
import { recentDate } from '../core/StudioDisplay'

interface Props {
  onImport: () => void
  onLibrary: () => void
  onManage: () => void
  onBrowse: () => void
  onFolder: () => void
  onOpen: (path: string) => void
  onRecording: (path: string) => void
  onEditor: () => void
  resume?: string
  recordSlot: (element: HTMLDivElement | null) => void
  refreshKey: string
}

export function StudioBrand() {
  return <span className="brand">
    <svg viewBox="0 0 40 40" width="32" height="32" aria-hidden>
      <path fill="currentColor" fillRule="evenodd" d="M2 11Q2 2 11 2H29Q38 2 38 11V29Q38 38 29 38H11Q2 38 2 29ZM14 12Q14 10 16 11L29 19Q31 20 29 21L16 29Q14 30 14 28Z"/>
      <path stroke="#082b2c" strokeWidth="2.7" strokeLinecap="round" d="M9 14V11Q9 9 11 9H14M31 26V29Q31 31 29 31H26" fill="none"/>
    </svg>DogSC
  </span>
}

export default function StudioHome(p: Props) {
  const [mode,change]=useState<'projects'|'videos'>('projects')
  const [version,refresh]=useState(0)
  const [projects,setProjects]=useState<ProjectCatalogEntry[]>([])
  const [clips,setClips]=useState<Awaited<ReturnType<typeof window.dogsc.listRecordings>>>([])
  const [state,setState]=useState<'ready'|'loading'|'error'>('loading')
  useEffect(()=>{
    let live=true
    setState('loading')
    async function load(){
      try {
        if(mode==='projects'){
          const data=await window.dogsc.listRecentProjects()
          if(live)setProjects(data)
        }else{
          const data=await window.dogsc.listRecordings()
          if(live)setClips(data)
        }
        if(live)setState('ready')
      }catch{if(live)setState('error')}
    }
    void load()
    return ()=>{live=false}
  },[mode,version,p.refreshKey])
  const isProjects=mode==='projects'
  function action(icon: ReactNode,name: string,click:()=>void,tone:string) {
    return <button className="quick-action" onClick={click}><span className={'tile '+tone}>{icon}</span>{name}<RightOutlined/></button>
  }
  const rows=isProjects ? projects.map(a=>({
    key:a.id, title:a.title, stamp:a.updatedAt, info:a.missing?'重新定位':a.recoverable?'可恢复':formatTimecode(a.duration),
    open:()=>a.missing||a.recoverable?p.onManage():p.onOpen(a.packageDir)
  })) : clips.map(c=>({key:c.path,title:c.name,stamp:c.createdAt,info:(c.size/1048576).toFixed(1)+' MB',open:()=>p.onRecording(c.path)}))
  return <main className="welcome"><div className="home-width">
    <section className="scenery">
      <Landscape/>
      <div className="intro">
        <h1>{p.resume?'继续创作':'开始创作'}</h1>
        <p>{p.resume || '从屏幕录制开始，或导入本地视频。'}</p>
        <div className="primary-actions">
          <div ref={p.recordSlot}/>
          <button className="start-import" onClick={p.onImport}><PlusOutlined/>导入视频</button>
          {p.resume && <button className="resume" onClick={p.onEditor}>返回剪辑<ArrowRightOutlined/></button>}
        </div>
      </div>
    </section>
    <nav className="shortcuts" aria-label="常用操作">
      {action(<FolderOpenOutlined/>,'打开工程',p.onBrowse,'mint')}
      {action(<AppstoreOutlined/>,'素材库',p.onLibrary,'lilac')}
      {action(<VideoCameraOutlined/>,'录制目录',p.onFolder,'apricot')}
      {action(<HistoryOutlined/>,'工程管理',p.onManage,'sky')}
    </nav>
    <section className="history">
      <div className="history-nav">
        <button aria-pressed={isProjects} onClick={()=>change('projects')}>最近工程</button>
        <button aria-pressed={!isProjects} onClick={()=>change('videos')}>最近录制</button>
        <button title="刷新列表" aria-label="刷新列表" onClick={()=>refresh(x=>x+1)}><ReloadOutlined spin={state==='loading'}/></button>
      </div>
      {state==='error'?<button className="history-empty" onClick={()=>refresh(x=>x+1)}>读取失败，点击重试</button>:
      !rows.length || state==='loading'?<div className="history-empty">
        <svg width="96" height="70" viewBox="0 0 96 70" aria-hidden>
          <g stroke="currentColor" fill="none" strokeWidth="1.6" strokeLinecap="round"><path d="M10 25h5m-2.5-2.5v5M78 11h7m-3.5-3.5v7M8 55h4m69 0h6"/></g>
          <path d="M18 53V19q0-4 4-4h16l7 6h25q5 0 5 5v27z" fill="currentColor" opacity=".52"/>
          <rect x="26" y="14" width="43" height="35" rx="4" transform="rotate(-9 47 31)" fill="var(--quiet)"/>
          <path d="M21 56q-4 0-4-4l-3-20q0-4 4-4h58q5 0 4 5l-4 20q-1 3-5 3z" fill="currentColor"/>
          <path d="M43 36v13l11-6.5z" fill="var(--panel)"/>
        </svg>
        <strong>{state==='loading'?'正在读取…':isProjects?'还没有工程':'还没有录制'}</strong>
        {state==='ready'&&<span>{isProjects?'保存工程后，就能在这里继续剪辑。':'录制结束后，视频会显示在这里。'}</span>}
      </div>:rows.map(a=><button className="history-row" key={a.key} onClick={a.open}>
        {isProjects?<FileOutlined/>:<PlaySquareOutlined/>}<strong title={a.title}>{a.title}</strong>
        <span>{a.info}</span><time>{recentDate(a.stamp)}</time><RightOutlined/>
      </button>)}
    </section>
  </div></main>
}
