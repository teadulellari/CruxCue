# Spring Boot sample

This application is the representative repository for CruxCue's first product slice.

The baseline supports reading and updating users. Spring caching is enabled, but no method is cached. Apply `scenarios/add-user-cache.patch` to create the medium-risk staged change used by the first Understanding Check: `getUser` becomes cacheable while `updateUser` does not evict the cached value.

```bash
git apply scenarios/add-user-cache.patch
git add src/main/java/dev/cruxcue/sample/user/UserService.java
```

From this staged state, `cruxcue analyze` should report:

- `UserService.getUser` as the changed method;
- `@Service` and `@Cacheable` as relevant annotations;
- `UserServiceTest` as the relevant test;
- medium risk because runtime behavior changed in a Spring service.
