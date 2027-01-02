// The RDF 1.2 competitor oracle: canonical N-Triples/N-Quads bytes and RDF/XML 1.2 graphs.
//
// Reads one job per stdin line:
//   `<id>\tcanonical\t<ntriples|nquads>\t<path>\t<base>`  read the syntax, write it back
//   `<id>\tgraph\t<rdfxml>\t<path>\t<base>`               read the syntax, write N-Triples
// and writes one line per job: `<id>\tok\t<base64 payload>` or `<id>\terror\t<detail>`.
// Base64 carries the exact output bytes on one tab-separated line, so the Python side compares
// bytes instead of trusting a re-serialised string.
//
// Not part of the build: `tools/rdf12-competitors.py` compiles it with the JDK on PATH against
// a Jena distribution named by JENA_HOME (or a checkout in /tmp).
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

import org.apache.jena.graph.Graph;
import org.apache.jena.graph.GraphMemFactory;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.riot.Lang;
import org.apache.jena.riot.RDFDataMgr;
import org.apache.jena.riot.RDFParser;
import org.apache.jena.riot.system.ErrorHandlerFactory;
import org.apache.jena.sparql.core.DatasetGraph;
import org.apache.jena.sparql.core.DatasetGraphFactory;

public final class Rdf12Oracle {
    private static Lang lang(String format) {
        switch (format) {
            case "ntriples": return Lang.NTRIPLES;
            case "nquads": return Lang.NQUADS;
            case "rdfxml": return Lang.RDFXML;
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
            try {
                String mode = parts[1];
                String format = parts[2];
                String path = parts[3];
                String base = parts[4];
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (mode.equals("canonical")) {
                    if (format.equals("nquads")) {
                        DatasetGraph dataset = DatasetGraphFactory.create();
                        RDFParser.create().source(path).lang(Lang.NQUADS).base(base)
                            .errorHandler(ErrorHandlerFactory.errorHandlerStd).parse(dataset);
                        RDFDataMgr.write(bytes, dataset, Lang.NQUADS);
                    } else {
                        Graph graph = GraphMemFactory.createDefaultGraph();
                        RDFParser.create().source(path).lang(Lang.NTRIPLES).base(base)
                            .errorHandler(ErrorHandlerFactory.errorHandlerStd).parse(graph);
                        RDFDataMgr.write(bytes, graph, Lang.NTRIPLES);
                    }
                } else if (mode.equals("graph")) {
                    Model model = ModelFactory.createDefaultModel();
                    RDFParser.create().source(path).lang(lang(format)).base(base)
                        .errorHandler(ErrorHandlerFactory.errorHandlerStd).parse(model);
                    RDFDataMgr.write(bytes, model, Lang.NTRIPLES);
                } else {
                    throw new IllegalArgumentException("unknown mode " + mode);
                }
                out.println(id + "\tok\t" + Base64.getEncoder().encodeToString(bytes.toByteArray()));
            } catch (Throwable error) {
                String detail = String.valueOf(error.getMessage() == null ? error.toString() : error.getMessage());
                detail = detail.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ');
                if (detail.length() > 200) detail = detail.substring(0, 200);
                out.println(id + "\terror\t" + detail);
            }
        }
    }
}
