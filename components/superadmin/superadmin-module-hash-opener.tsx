"use client"

import { useEffect } from "react"

// Abre y scrollea el <details> del módulo cuando la URL trae #id (por ejemplo /superadmin#venues).
export function SuperAdminModuleHashOpener({ id }: { id: string }) {
  useEffect(() => {
    const el = document.getElementById(id)
    if (!(el instanceof HTMLDetailsElement)) return

    const openIfHash = () => {
      if (window.location.hash !== `#${id}`) return
      el.open = true
      el.scrollIntoView({ block: "start" })
    }

    openIfHash()
    window.addEventListener("hashchange", openIfHash)
    return () => window.removeEventListener("hashchange", openIfHash)
  }, [id])

  return null
}
