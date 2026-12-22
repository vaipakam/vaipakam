## Thread — Contracts CI runs in parallel parts

The contracts check on a pull request had grown past two hours as one job, close to its time limit, and a job that hits its limit keeps none of its work. It now builds once, saves that build, and runs the remaining checks and each group of deploy tests side by side from it.

Nothing is left out. The required check keeps its name and passes only when every part passed, and the list of test groups comes from the same script a deploy machine runs. An operator's own pre-deploy check is unchanged.
