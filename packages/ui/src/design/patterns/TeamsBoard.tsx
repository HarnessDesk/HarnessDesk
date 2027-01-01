import { useId, type ReactNode } from 'react'
import { BoardColumn } from '../ui/board'
import { Button } from '../ui/button'
import { Dot, Text } from './Settings'
import { BoardCard } from './BoardCard'
import { SegmentMeter, type SegmentStepState } from '../ui/chart'
import { StateMark } from '../ui/state-mark'
import { IssueMark, issueSummary } from './Menu'
import { PageOptions } from './PageOptions'
import { wholeTokens } from '../../lib/whole-tokens'
import { CaretIcon, PlusIcon } from '../../components/Icons'
import styles from './TeamsBoard.module.css'

/** The Teams page's head: creation, project scope and search. */
export const TeamsBoardToolbar = ({create,disabled,chooseFolder,project,projects,changeProject,search,changeSearch}: {
 readonly create:()=>void; readonly disabled:boolean; readonly chooseFolder?:()=>void; readonly project:string
 readonly projects:readonly {readonly id:string;readonly label:string}[]; readonly changeProject:(id:string)=>void
 readonly search:string; readonly changeSearch:(value:string)=>void
}) => <PageOptions title="Teams" action={disabled && chooseFolder
  ? {label:'Choose folder…',run:chooseFolder}
  : {label:'New Team',icon:<PlusIcon/>,disabled:disabled?'Open a project folder first.':false,run:create}}
  choices={[{id:'project',label:'Filter Teams by project',mode:'menu',value:project,change:changeProject,
   items:[{value:'',label:'All projects'},...projects.map(one=>({value:one.id,label:one.label}))]}]}
  search={{label:'Search Teams',value:search,change:changeSearch}}/>

/** Fixed attention columns retain their order and stack together in a narrow pane. */
export const TeamsBoard = ({children}: {readonly children:ReactNode}) => <div data-slot="teams-board" className={styles.board}>{children}</div>

/** A column says the state once, with its count; with no Team in it, that is all it draws. */
export const TeamsBoardColumn = ({label,count,children}: {
 readonly label:string; readonly count:number; readonly children:ReactNode
}) => <BoardColumn data-slot="teams-board-column" aria-label={label} className={styles.column} headingAs="h2" width="fluid"
 title={label} count={count}>{children}</BoardColumn>

/** One Team's work, observed Run path and faces, with a single keyboard opening. */
export const TeamsBoardCard = ({id,title,brief,summary,issue,said,attention=false,unread=false,path,faces,project,age,open}: {
 readonly id:string; readonly title:string; readonly brief:string; readonly summary:string; readonly issue?:string
 /** A sentence of the issue the card shows whole, wrapped, instead of its first clause cut to a line. */
 readonly said?:string; readonly attention?:boolean; readonly unread?:boolean
 readonly path:readonly {readonly id:string;readonly label:string;readonly state:SegmentStepState}[]
 readonly faces?:ReactNode; readonly project:string; readonly age:ReactNode; readonly open:()=>void
}) => {
 const description=useId(),facts=useId(),currentStep=useId()
 const active = path.filter(step => step.state !== 'done' && step.state !== 'future')
 const stepCaption = active.map(step => `${step.label} · ${step.state === 'current' ? 'working' : step.state}`).join(' / ')
 const shortIssue = said ?? (issue && issue !== summary ? issueSummary(issue) : undefined)
 return <BoardCard data-team-row={id} label={`Open ${title}`} title={<span className={styles.title}>{wholeTokens(title)}</span>} onOpen={open} aria-describedby={[stepCaption && currentStep, description, facts].filter(Boolean).join(' ')}
  titleProps={{'data-slot':'team-title',title:brief}} titleAside={unread && <Dot state="new" aria-label="Unread changes"/>}
  detail={attention || issue ? <span className={styles.detail}>
    {/* The kind of ask, then what it asks. The mark stands only where the line leaves some of the reason out, and holds all of it. */}
    <span className={styles.status}>{attention ? <StateMark state="needs" whole>{summary}</StateMark> : summary}{issue && issue !== summary && shortIssue !== issue.trim() && <IssueMark message={issue}/>}</span>
    {shortIssue && <span className={said ? styles.said : styles.reason}>{shortIssue}</span>}
  </span> : summary}
  detailProps={{id:description,'data-slot':'team-detail',title:issue??summary}} detailLines={attention || issue?undefined:1}
  footer={<><span className={styles.progress}>{faces}{path.length>0 && <span className={styles.path} data-slot="team-path">
   <SegmentMeter steps={path.map(step=>({...step,key:step.id}))}
   label={path.map(step=>`${step.label}: ${step.state==='future'?'not reached':step.state}`).join(', ')}/></span>}</span>
   {stepCaption && <span id={currentStep} className="sr-only">{stepCaption}</span>}
   <Text id={facts} role="meta" className={styles.facts}><span className={styles.project} title={project}>{project}</span><span>·</span><span data-slot="team-age">{age}</span></Text></>}/>
}

/** Wrapped receipts cost no card height until their group is opened. */
export const TeamsBoardWrapped = ({count,open,toggle,children}: {readonly count:number;readonly open:boolean;readonly toggle:()=>void;readonly children:ReactNode}) => {
 const id=useId()
 return <><Button variant="ghost" size="sm" className={styles.wrapped} aria-expanded={open} aria-controls={id} onClick={toggle}><Text role="meta">Wrapped · {count}</Text><CaretIcon data-open={open||undefined}/></Button>
  <div id={id} hidden={!open} className={styles.cards}>{open?children:null}</div></>
}
