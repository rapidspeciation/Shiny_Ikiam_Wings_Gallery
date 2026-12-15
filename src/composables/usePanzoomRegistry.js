import { onMounted, onUnmounted } from 'vue'

// Maps each registered Panzoom instance to an optional custom reset handler
// (e.g. re-framing on wings when "Zoom to wings" is active).
const instances = new Map()

export function usePanzoomRegistry() {
  const register = (instance, onReset = null) => {
    instances.set(instance, typeof onReset === 'function' ? onReset : null)
  }

  const unregister = (instance) => {
    instances.delete(instance)
  }

  const zoomAll = (e) => {
    const delta = e.deltaY === 0 && e.deltaX ? e.deltaX : e.deltaY
    const scaleMultiplier = delta < 0 ? 1.1 : 0.9

    instances.forEach((_, pz) => {
      const currentScale = pz.getScale()
      pz.zoom(currentScale * scaleMultiplier, { animate: true })
    })
  }

  const resetAll = () => {
    instances.forEach((onReset, pz) => {
      if (onReset) onReset()
      else pz.reset({ animate: true })
    })
  }

  const attachGlobalListeners = () => {
    const handler = (e) => {
      if (e.shiftKey) {
        e.preventDefault()
        zoomAll(e)
      }
    }
    onMounted(() => {
      window.addEventListener('wheel', handler, { passive: false })
    })
    onUnmounted(() => {
      window.removeEventListener('wheel', handler)
    })
  }

  return {
    register,
    unregister,
    zoomAll,
    resetAll,
    attachGlobalListeners
  }
}
