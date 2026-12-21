import partyPoster from './assets/party-poster.png'
import pinkPoster from './assets/pink-poster.png'
import portfolioCover from './assets/portfolio-cover.png'
import type { Project } from './projects'
import type { WorkspaceData } from './workspaceStorage'

const demoProjects: Project[] = [
  { id: 'folder-1', name: '未命名文件夹', type: 'folder', time: '编辑于一天前' },
  { id: 'folder-2', name: '未命名文件夹', type: 'folder', time: '编辑于一天前' },
  { id: 'folder-3', name: '未命名文件夹', type: 'folder', time: '编辑于一天前' },
  { id: 'kv', name: 'KV设计', type: 'canvas', time: '编辑于1天前' },
  { id: 'canvas-1', name: '未命名画布', type: 'canvas', time: '编辑于3天前' },
  { id: 'canvas-2', name: '未命名画布', type: 'canvas', time: '编辑于1月前' },
  { id: 'canvas-3', name: '未命名画布', type: 'canvas', time: '编辑于5月4号' },
  { id: 'poster', name: '海报设计', type: 'canvas', time: '编辑于一天前', folder: 'folder-1', cover: portfolioCover },
  { id: 'character', name: 'IP角色探索', type: 'canvas', time: '编辑于一天前', folder: 'folder-2', cover: pinkPoster },
  { id: 'character-poster', name: '角色海报', type: 'canvas', time: '编辑于一天前', folder: 'folder-2', cover: partyPoster },
  { id: 'campaign-visual', name: '活动主视觉', type: 'canvas', time: '编辑于一天前', folder: 'folder-3', cover: partyPoster },
  { id: 'campaign-poster', name: '活动海报', type: 'canvas', time: '编辑于一天前', folder: 'folder-3', cover: pinkPoster },
  { id: 'campaign-layout', name: '版式探索', type: 'canvas', time: '编辑于一天前', folder: 'folder-3', cover: portfolioCover },
]

function sameProject(project: Project, demo: Project) {
  const savedFields: Record<string, unknown> = { ...project }
  const demoFields: Record<string, unknown> = { ...demo }
  // Missing fields and undefined fields are equivalent in older workspace records.
  return Object.keys({ ...savedFields, ...demoFields }).every((key) => savedFields[key] === demoFields[key])
}

export function removeUnchangedDemoProjects(data: WorkspaceData): WorkspaceData {
  const removed = new Set<string>()
  for (const project of data.projects) {
    const demo = demoProjects.find(({ id }) => id === project.id)
    if (demo && sameProject(project, demo)) removed.add(project.id)
  }
  for (const project of data.projects) {
    if (project.type === 'canvas' && project.folder && !removed.has(project.id)) removed.delete(project.folder)
  }
  if (!removed.size) return data

  return {
    ...data,
    projects: data.projects.filter(({ id }) => !removed.has(id)),
    openIds: data.openIds.filter((id) => !removed.has(id)),
    activeId: data.activeId && removed.has(data.activeId) ? null : data.activeId,
    folderId: data.folderId && removed.has(data.folderId) ? null : data.folderId,
  }
}
