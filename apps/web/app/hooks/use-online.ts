import { useSyncExternalStore } from 'react'
import { onlineManager } from '@tanstack/react-query'

const subscribe = (onChange: () => void) => onlineManager.subscribe(onChange)
const isOnline = () => onlineManager.isOnline()

/** Is there a connection, as the query client sees it. */
export const useOnline = (): boolean => useSyncExternalStore(subscribe, isOnline, isOnline)
