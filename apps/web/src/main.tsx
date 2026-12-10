import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { createAppRouter } from './app'
import { createQueryClient } from './lib/query-client'

const router = createAppRouter()
const queryClient = createQueryClient({
  onSignedOut: () => {
    queryClient.clear()
    void router.navigate({ to: '/sign-in' })
  },
})

const container = document.getElementById('root')
if (!container) throw new Error('index.html has no #root element')

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
