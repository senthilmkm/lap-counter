# Orbit: Free-Tier Monetization Strategies

This document analyzes the "Casual Park/Track Walker" problem and outlines three practical strategies to convert free users into paying subscribers.

---

## 1. The Context: The "400m Track Walker" Dilemma

A common fitness scenario:
* A standard outdoor running track or school playground loop is **400 meters**.
* A casual walker doing **5 laps** covers:
  $$\text{5 laps} \times 400\text{m} = 2,000\text{m (2 km / ~1.25 miles)}$$
* For an everyday fitness walker, **2 km (20–25 minutes)** is their entire daily workout.
* **The Loophole:** If `maxFreeLaps` is set to **5**, these users will never exceed 5 laps in a single session. They can use Orbit completely free every day without ever hitting a paywall.

---

## 2. The Three Monetization Strategies

### Strategy 1: Lower the Free Cap to 3 Laps (Direct Metric Fix)
* **How It Works:**
  * Change `maxFreeLaps: 3` in `pricing.json`.
  * Free users can only set their target laps up to 3 laps per session.
* **The Impact on Users:**
  * On a 400m track, 3 laps = **1.2 km (~12–15 minutes)**.
  * A user wanting a full 20–25 minute walk (5 laps) will be blocked from starting or forced to upgrade.
* **Pros:**
  * Directly closes the loophole for 400m track and park walkers.
  * Very easy to test (simply change `maxFreeLaps` in `pricing.json`).
* **Cons:**
  * For small indoor apartment loops (e.g., 50–100m), 3 laps is very brief (~2–3 minutes). Indoor users would need to restart frequently.
* **Implementation:**
  * In `pricing.json`: `"maxFreeLaps": 3`
  * In `App.tsx`: The UI disclaimer will automatically update to *"⚠️ Laps capped at 3 on the free tier."*

---

### Strategy 2: Value & Motivation Monetization (Current Setup)
* **How It Works:**
  * Keep `maxFreeLaps: 5`.
  * Let casual users have basic lap counting for free, but aggressively gate the features that make exercise rewarding over time:
    1. **In-Ear Audio Ghost Pacer:** Race against their historical best lap with audio split cues (*"Lap 3: 4 seconds faster than yesterday"*). Free tier only gets basic counting.
    2. **Workout History Lock (Active):** Free users can only see their last 3 workouts. By Friday, their Monday and Tuesday sessions are locked.
    3. **Analytics Gating (Active):** Cadence consistency, stride length estimation, and PR badges are gated behind Pro.
    4. **Data Exports (Active):** GPX and CSV file exports are Pro-only.
* **Pros:**
  * Generates goodwill, high user ratings, and daily word-of-mouth.
  * Users pay when they want to get faster, track long-term health, or hear in-ear coaching without looking at their phone.
* **Cons:**
  * Unambitious walkers who only want a raw tally counter will remain on the free tier indefinitely.

---

### Strategy 3: The "First 5 Full Workouts Free" Model (Onboarding Quota)
* **How It Works:**
  * Remove the per-session lap cap during the user's first 5 workouts.
  * A new user can do 5, 10, or 20 laps for their first 5 recorded workouts.
  * On workout #6, the app locks the Start button with the prompt:
    > *"You've completed 5 workouts with Orbit! Start your 7-Day Free Trial to continue tracking your fitness."*
* **The Psychology:**
  * Gives the user 1 full week to build a daily habit, see their GPS map, and fall in love with the sensor fusion.
  * Once they've done 5 workouts, they have demonstrated high engagement and are far more likely to start a 7-day trial than on Day 1.
* **Pros:**
  * Highest trial conversion rate among engaged users.
  * Solves both indoor and outdoor loop size discrepancies.
* **Cons:**
  * Requires a counter in SQLite (`database.ts`) to track total completed workouts.
  * Completely blocks free usage after workout #5 unless they subscribe.

---

## 3. Summary Comparison

| Strategy | Difficulty to Implement | User Friction | Expected Impact on Conversions |
| :--- | :--- | :--- | :--- |
| **1. Reduce `maxFreeLaps` to 3** | Very Low (1 config line) | Medium | Catches 400m track walkers immediately. |
| **2. Motivate via Ghost Pacer / History (Current)** | Done | Low | Sells convenience and personal progress. |
| **3. First 5 Workouts Free** | Medium (Database counter) | High after Day 5 | Highest conversion from active habituated users. |
