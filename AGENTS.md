# Architecture rules

- Route home-page captures through the existing Caixa review using the layout outlet context; one creation flow avoids inconsistent classification and persistence.
- Treat note/task/project as the active AI entity set and ignore legacy entities at read boundaries; stored legacy records remain compatible without appearing in active workflows.
- Aggregate project progress from links in either direction and deduplicate project/task pairs; a bidirectional link must count once regardless of insertion direction.
