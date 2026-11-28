import { noindex } from '../../lib/seo'

export const metadata = noindex('Morning check')

export default function Layout({ children }) {
  return children
}
