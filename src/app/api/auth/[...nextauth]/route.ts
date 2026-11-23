// Import handlers from lib auth; root '@/auth' alias doesn't map to repo root.
import { handlers } from '@/lib/auth'
export const { GET, POST } = handlers
