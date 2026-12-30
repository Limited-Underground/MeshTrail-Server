// Opens one page the way Safari and other Mac programs check certificates.
import Foundation
let done = DispatchSemaphore(value: 0)
URLSession(configuration: .ephemeral).dataTask(with: URL(string: CommandLine.arguments[1])!) { _, _, error in
  if let error { print((error as NSError).code) }
  done.signal()
}.resume()
_ = done.wait(timeout: .now() + 20)
