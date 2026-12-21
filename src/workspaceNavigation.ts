import type { WorkspaceData } from './workspaceStorage'
import { isInTrash } from './projects'

type WorkspaceNavigation = Pick<WorkspaceData, 'activeId' | 'openIds' | 'assetTab' | 'folderId' | 'filter'>

export function initialWorkspaceNavigation(saved?: WorkspaceData, restore = false): WorkspaceNavigation {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  if ((restore || navigation?.type === 'reload') && saved) {
    // A reload belongs to this history entry. Older app versions saved the view only in IndexedDB.
    const view: WorkspaceNavigation = history.state?.canvasWorkspaceView ?? saved
    const available = new Map(saved.projects.map(project => [project.id, project]))
    const openIds = view.openIds.filter(id => {
      const project = available.get(id)
      return project?.type === 'canvas' && !isInTrash(saved.projects, project)
    })
    const folder = view.folderId ? available.get(view.folderId) : undefined
    return {
      activeId: view.activeId && openIds.includes(view.activeId) ? view.activeId : null,
      openIds, assetTab: view.assetTab, filter: view.filter,
      folderId: folder?.type === 'folder' && !folder.trashed ? folder.id : null,
    }
  }
  return { activeId: null, openIds: [], folderId: null, filter: 'recent' }
}

export function rememberWorkspaceNavigation(view: WorkspaceNavigation) {
  history.replaceState({ ...history.state, canvasWorkspaceView: view }, '')
}
