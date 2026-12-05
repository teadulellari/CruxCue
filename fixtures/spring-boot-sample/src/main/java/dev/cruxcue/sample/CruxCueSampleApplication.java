package dev.cruxcue.sample;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.cache.annotation.EnableCaching;

@EnableCaching
@SpringBootApplication
public class CruxCueSampleApplication {

    public static void main(String[] args) {
        SpringApplication.run(CruxCueSampleApplication.class, args);
    }
}
