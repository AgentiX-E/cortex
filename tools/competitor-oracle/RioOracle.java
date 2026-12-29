// The RDF4J half of the competitor acceptance run.
//
// Same job format as JenaOracle: `<id>\t<format>\t<path>\t<base>` per stdin line, one answer
// line per job: `<id>\t<ok|error>\t<detail>`. One JVM for the whole corpus for the same reason.
//
// Not part of the build: `tools/competitor-acceptance.py` compiles it with the JDK on PATH
// against the RDF4J Rio jars named by RDF4J_CLASSPATH (or resolved by Maven into /tmp).
import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.io.Reader;
import java.nio.charset.StandardCharsets;

import org.eclipse.rdf4j.model.Statement;
import org.eclipse.rdf4j.rio.RDFFormat;
import org.eclipse.rdf4j.rio.RDFParser;
import org.eclipse.rdf4j.rio.Rio;
import org.eclipse.rdf4j.rio.helpers.AbstractRDFHandler;

public final class RioOracle {
    private static RDFFormat format_of(String format) {
        switch (format) {
            case "turtle": return RDFFormat.TURTLE;
            case "ntriples": return RDFFormat.NTRIPLES;
            case "nquads": return RDFFormat.NQUADS;
            case "trig": return RDFFormat.TRIG;
            case "rdfxml": return RDFFormat.RDFXML;
            default: throw new IllegalArgumentException("unknown format " + format);
        }
    }

    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = in.readLine()) != null) {
            if (line.isEmpty()) continue;
            String[] parts = line.split("\t", -1);
            String id = parts[0];
            String format = parts[1];
            String path = parts[2];
            String base = parts[3];
            try {
                RDFParser parser = Rio.createParser(format_of(format));
                final int[] count = {0};
                parser.setRDFHandler(new AbstractRDFHandler() {
                    @Override
                    public void handleStatement(Statement statement) {
                        count[0]++;
                    }
                });
                try (Reader reader = new InputStreamReader(new FileInputStream(path), StandardCharsets.UTF_8)) {
                    parser.parse(reader, base);
                }
                out.println(id + "\tok\t" + count[0]);
            } catch (Throwable error) {
                String detail = String.valueOf(error.getMessage() == null ? error.toString() : error.getMessage());
                detail = detail.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ');
                if (detail.length() > 200) detail = detail.substring(0, 200);
                out.println(id + "\terror\t" + detail);
            }
        }
    }
}
