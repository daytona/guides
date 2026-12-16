import daytona from '@daytona/convex/convex.config.js'
import { defineApp } from 'convex/server'
import { v } from 'convex/values'

// Components can't read this app's env vars, so pass the key down. Passing it
// by reference means the component always sees the current value — rotating
// the key does not need a redeploy. @daytona/convex 2.x reads this for
// runBackground; synchronous calls also forward DAYTONA_API_KEY from the
// deployment environment.
const app = defineApp({
  env: { DAYTONA_API_KEY: v.string() },
})
app.use(daytona, {
  env: { DAYTONA_API_KEY: app.env.DAYTONA_API_KEY },
})

export default app
